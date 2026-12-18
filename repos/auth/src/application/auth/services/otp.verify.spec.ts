import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { BadRequestException, HttpException } from "@nestjs/common";
import type {
  EmailOtpRecord,
  EmailOtpStore,
  NewEmailOtp,
} from "../ports/email-otp-store";
import { EXAMPLE_OTP_PEPPER, OtpService } from "./otp.service";

const EMAIL = "ana@example.com";

/** Store em memória com a mesma semântica condicional do adapter Prisma. */
class FakeStore implements EmailOtpStore {
  rows: (EmailOtpRecord & { consumedAt: Date | null })[] = [];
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
  async invalidateActive(email: string) {
    for (const r of this.rows)
      if (r.email === email && !r.consumedAt) r.consumedAt = new Date();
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
  });
  return store.rows[0];
}

describe("OtpService.verify (AC5, ADR-012)", () => {
  it("código certo consome e devolve o nome", async () => {
    const store = new FakeStore();
    seed(store);
    const result = await new OtpService(store).verify(EMAIL, "424242");
    expect(result).toEqual({ email: EMAIL, fullName: "Ana" });
    expect(store.rows[0].consumedAt).not.toBeNull();
  });

  it("código errado conta a tentativa e responde 400", async () => {
    const store = new FakeStore();
    const row = seed(store);
    await expect(
      new OtpService(store).verify(EMAIL, "000000"),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(row.attempts).toBe(1);
    expect(row.consumedAt).toBeNull();
  });

  it("depois de 5 tentativas erradas, o certo dá 429", async () => {
    const store = new FakeStore();
    seed(store);
    const otp = new OtpService(store);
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
    const otp = new OtpService(store);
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
      new OtpService(store).verify(EMAIL, "424242"),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(row.attempts).toBe(0);
  });
});
