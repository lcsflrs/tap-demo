import { describe, expect, it, jest } from "bun:test";
import { createHash } from "node:crypto";
import {
  BadRequestException,
  HttpException,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import type {
  EmailOtpRecord,
  EmailOtpStore,
  NewEmailOtp,
  OtpRequestKey,
} from "../ports/email-otp-store";
import { EmailDeliveryError } from "../ports/email-sender";
import { EXAMPLE_OTP_PEPPER, OtpService } from "./otp.service";

const noMail = { sendOtp: async () => undefined };

const EMAIL = "ana@example.com";

/** Store em memória com a mesma semântica condicional do adapter Prisma. */
class FakeStore implements EmailOtpStore {
  rows: (EmailOtpRecord & {
    consumedAt: Date | null;
    requestIpHash: string | null;
  })[] = [];
  locks: OtpRequestKey[][] = [];
  async lockRequests(keys: OtpRequestKey[]) {
    this.locks.push(keys);
  }
  async countRequestsSince(key: OtpRequestKey, since: Date) {
    return this.rows.filter(
      (r) =>
        r.createdAt >= since &&
        ("email" in key
          ? r.email === key.email
          : r.requestIpHash === key.ipHash),
    ).length;
  }
  async latestActive(email: string) {
    return (
      this.rows
        .filter((r) => r.email === email && !r.consumedAt)
        .sort((a, b) => +b.createdAt - +a.createdAt)[0] ?? null
    );
  }
  async create(data: NewEmailOtp) {
    const row = {
      ...data,
      id: `otp-${this.rows.length + 1}`,
      attempts: 0,
      createdAt: new Date(),
      consumedAt: null,
    };
    this.rows.push(row);
    return row;
  }
  async invalidateOthers(email: string, keepId: string, before: Date) {
    for (const r of this.rows)
      if (
        r.email === email &&
        !r.consumedAt &&
        r.id !== keepId &&
        r.createdAt < before
      )
        r.consumedAt = new Date();
  }
  async reserveAttempt(id: string, max: number) {
    const r = this.rows.find((x) => x.id === id);
    if (!r || r.consumedAt || r.attempts >= max) return false;
    r.attempts += 1;
    return true;
  }
  async consume(id: string) {
    const r = this.rows.find((x) => x.id === id);
    if (!r || r.consumedAt) return false;
    r.consumedAt = new Date();
    return true;
  }
}

function seed(store: FakeStore, code = "424242", minutes = 10) {
  store.rows.push({
    id: "otp-1",
    email: EMAIL,
    fullName: "Ana",
    codeHash: createHash("sha256")
      .update(`${EXAMPLE_OTP_PEPPER}:${code}`)
      .digest("hex"),
    expiresAt: new Date(Date.now() + minutes * 60_000),
    attempts: 0,
    createdAt: new Date(),
    consumedAt: null,
    requestIpHash: null,
  });
  return store.rows[0];
}

describe("OtpService.verify (AC5, ADR-012)", () => {
  it("código certo consome e devolve o nome", async () => {
    const store = new FakeStore();
    seed(store);
    const result = await new OtpService(store, noMail).verify(EMAIL, "424242");
    expect(result).toEqual({ email: EMAIL, fullName: "Ana" });
    expect(store.rows[0].consumedAt).not.toBeNull();
  });

  it("código errado conta a tentativa e responde 400", async () => {
    const store = new FakeStore();
    const row = seed(store);
    await expect(
      new OtpService(store, noMail).verify(EMAIL, "000000"),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(row.attempts).toBe(1);
    expect(row.consumedAt).toBeNull();
  });

  it("depois de 5 tentativas erradas, o certo dá 429", async () => {
    const store = new FakeStore();
    seed(store);
    const otp = new OtpService(store, noMail);
    for (let i = 0; i < 5; i++) {
      await otp.verify(EMAIL, "000000").catch(() => undefined);
    }
    const err = await otp.verify(EMAIL, "424242").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getStatus()).toBe(429);
  });

  it("dois verifies certos em paralelo: exatamente um sucesso", async () => {
    const store = new FakeStore();
    seed(store);
    const otp = new OtpService(store, noMail);
    const results = await Promise.allSettled([
      otp.verify(EMAIL, "424242"),
      otp.verify(EMAIL, "424242"),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("expirado responde 400 sem contar tentativa", async () => {
    const store = new FakeStore();
    const row = seed(store, "424242", -1);
    await expect(
      new OtpService(store, noMail).verify(EMAIL, "424242"),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(row.attempts).toBe(0);
  });
});

const BIA = "bia@example.com";

describe("OtpService.prepare/deliver (AC3, ADR-012)", () => {
  it("entrega o código gravado e só então invalida os anteriores", async () => {
    const store = new FakeStore();
    const sent: unknown[] = [];
    const otp = new OtpService(store, {
      sendOtp: async (m) => void sent.push(m),
    });
    const old = await store.create({
      email: BIA,
      fullName: "Bia",
      codeHash: "x",
      expiresAt: new Date(Date.now() + 60_000),
      requestIpHash: null,
    });
    old.createdAt = new Date(Date.now() - 60_000);

    const prepared = await otp.prepare(BIA, "Bia");
    expect(store.rows.find((r) => r.id === old.id)?.consumedAt).toBeNull();

    await expect(otp.deliver(prepared)).resolves.toEqual({
      expiresInSeconds: prepared.expiresInSeconds,
    });
    expect(sent).toEqual([
      expect.objectContaining({ to: BIA, code: prepared.code }),
    ]);
    expect(store.rows.find((r) => r.id === old.id)?.consumedAt).not.toBeNull();
    expect(
      store.rows.find((r) => r.id === prepared.otpId)?.consumedAt,
    ).toBeNull();
  });

  it("falha do provedor responde 503, consome o código (conta nos limites) e mantém os anteriores", async () => {
    jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const store = new FakeStore();
    const otp = new OtpService(store, {
      sendOtp: async () => {
        throw new EmailDeliveryError("smtp down");
      },
    });
    const prepared = await otp.prepare(BIA, "Bia");

    await expect(otp.deliver(prepared)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    const row = store.rows.find((r) => r.id === prepared.otpId);
    // A linha fica (consumida): o código não vale, mas o pedido conta.
    expect(row?.consumedAt).not.toBeNull();
    expect(await store.countRequestsSince({ email: BIA }, new Date(0))).toBe(1);
    // Consumida não trava o cooldown: o usuário pode pedir de novo na hora.
    await expect(otp.prepare(BIA, "Bia")).resolves.toBeDefined();
    jest.restoreAllMocks();
  });

  it("entrega de B não consome um código C gravado depois dela", async () => {
    const store = new FakeStore();
    const otp = new OtpService(store, { sendOtp: async () => undefined });
    const prevCooldown = process.env.AUTH_OTP_RESEND_COOLDOWN_SECONDS;
    process.env.AUTH_OTP_RESEND_COOLDOWN_SECONDS = "0";
    try {
      const b = await otp.prepare(BIA, "Bia");
      await new Promise((r) => setTimeout(r, 5));
      const c = await otp.prepare(BIA, "Bia");
      await otp.deliver(b);
      expect(store.rows.find((r) => r.id === c.otpId)?.consumedAt).toBeNull();
    } finally {
      if (prevCooldown === undefined)
        delete process.env.AUTH_OTP_RESEND_COOLDOWN_SECONDS;
      else process.env.AUTH_OTP_RESEND_COOLDOWN_SECONDS = prevCooldown;
    }
  });

  it.each([
    ["quebra de linha", "Fulano\n\nSua conta foi bloqueada"],
    ["caractere de controle", "Fulano\u0007"],
    ["override bidi", "Fulano\u202e"],
    ["longo demais", "x".repeat(81)],
  ])("recusa fullName com %s", async (_label, fullName) => {
    const otp = new OtpService(new FakeStore(), {
      sendOtp: async () => undefined,
    });
    await expect(otp.prepare(BIA, fullName)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});

describe("OtpService.prepare — limites por e-mail e IP (AC6, ADR-012)", () => {
  const MAIL = "cai@example.com";
  const noMail = { sendOtp: async () => undefined };

  /** Linhas antigas (fora do cooldown) para simular pedidos anteriores. */
  function past(store: FakeStore, n: number, minutesAgo: number, ip?: string) {
    for (let i = 0; i < n; i++) {
      store.rows.push({
        id: `past-${store.rows.length}`,
        email: MAIL,
        fullName: "Cai",
        codeHash: "x",
        expiresAt: new Date(Date.now() - 60_000),
        attempts: 0,
        createdAt: new Date(Date.now() - minutesAgo * 60_000),
        consumedAt: new Date(),
        requestIpHash: ip ?? null,
      });
    }
  }

  async function status(p: Promise<unknown>): Promise<number> {
    return p.then(
      () => 200,
      (e: unknown) => (e as HttpException).getStatus(),
    );
  }

  it("trava o e-mail no degrau curto (5 em 15 min)", async () => {
    const store = new FakeStore();
    past(store, 5, 5);
    const otp = new OtpService(store, noMail);
    expect(await status(otp.prepare(MAIL, "Cai"))).toBe(429);
  });

  it("trava o e-mail no degrau diário (20 em 24 h) mesmo com a janela curta livre", async () => {
    const store = new FakeStore();
    past(store, 20, 120);
    const otp = new OtpService(store, noMail);
    expect(await status(otp.prepare(MAIL, "Cai"))).toBe(429);
  });

  it("libera quando os pedidos antigos saem da janela", async () => {
    const store = new FakeStore();
    past(store, 4, 5);
    past(store, 10, 60 * 25);
    const otp = new OtpService(store, noMail);
    expect(await status(otp.prepare(MAIL, "Cai"))).toBe(200);
  });

  it("trava o IP no degrau curto, para e-mails diferentes", async () => {
    const store = new FakeStore();
    const otp = new OtpService(store, noMail);
    for (let i = 0; i < 30; i++) {
      await otp.prepare(`u${i}@example.com`, "U", "203.0.113.9");
    }
    expect(
      await status(otp.prepare("outro@example.com", "U", "203.0.113.9")),
    ).toBe(429);
    // Outro IP e pedido sem IP seguem livres.
    expect(
      await status(otp.prepare("outro@example.com", "U", "203.0.113.10")),
    ).toBe(200);
  });

  it("guarda só o hash do IP, e IPv6 do mesmo /64 conta junto", async () => {
    const store = new FakeStore();
    const otp = new OtpService(store, noMail);
    await otp.prepare("a@example.com", "A", "2001:db8:1:2::1");
    await otp.prepare("b@example.com", "B", "2001:db8:1:2:ffff::9");
    const [a, b] = store.rows;
    expect(a.requestIpHash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.requestIpHash).toBe(b.requestIpHash);
    expect(JSON.stringify(store.rows)).not.toContain("2001:db8");
  });

  it("trava as chaves de e-mail e IP antes de contar", async () => {
    const store = new FakeStore();
    await new OtpService(store, noMail).prepare(MAIL, "Cai", "198.51.100.7");
    expect(store.locks).toHaveLength(1);
    expect(store.locks[0]).toEqual([
      { email: MAIL },
      { ipHash: expect.stringMatching(/^[0-9a-f]{64}$/) },
    ]);
  });
});
