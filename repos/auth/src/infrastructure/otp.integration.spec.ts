import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { HttpException } from "@nestjs/common";
import { PrismaPg } from "@prisma/adapter-pg";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Pool } from "pg";
import { PrismaClient } from "../../generated/prisma/client";
import { OtpService } from "../application/auth/services/otp.service";
import { EmailOtpPrismaStore } from "./repositories/email-otp-prisma.store";

/**
 * Atomicidade do OTP contra o Postgres real (US-23, AC5). Fora de transação,
 * como o handler roda. Gate local: só com OUTBOX_IT_DATABASE_URL.
 */
const DATABASE_URL = process.env.OUTBOX_IT_DATABASE_URL;
const SCHEMA = `auth_it_${process.pid}`;
const EMAIL = "it@example.com";

let prisma: PrismaClient;
let pool: Pool;

async function runScript(sql: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query(sql);
  } finally {
    client.release();
  }
}

function migrationsSql(): string {
  const dir = join(__dirname, "../../prisma/migrations");
  return [
    "20260811043500_init",
    "20261218120000_email_otp_request_ip",
    "20261219130000_user_pendent_data",
  ]
    .map((m) => readFileSync(join(dir, m, "migration.sql"), "utf8"))
    .join("\n");
}

beforeAll(async () => {
  if (!DATABASE_URL) return;
  pool = new Pool({ connectionString: DATABASE_URL });
  await runScript(`CREATE SCHEMA "${SCHEMA}"; SET search_path TO "${SCHEMA}";`);
  await runScript(`SET search_path TO "${SCHEMA}";\n${migrationsSql()}`);
  prisma = new PrismaClient({
    adapter: new PrismaPg(pool, { schema: SCHEMA }),
  });
});

afterAll(async () => {
  if (!DATABASE_URL) return;
  await runScript(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
  await prisma.$disconnect();
  await pool.end();
});

describe.skipIf(!DATABASE_URL)("OTP atômico (integração, Postgres)", () => {
  function service() {
    const store = new EmailOtpPrismaStore({ tx: prisma } as never);
    const noMail = { sendOtp: async () => undefined };
    return { otp: new OtpService(store, noMail), store };
  }

  /** prepare dentro de uma transação real, como o handler (advisory lock). */
  function prepareInTx(email: string, ip?: string) {
    return prisma.$transaction(async (tx) => {
      const store = new EmailOtpPrismaStore({ tx } as never);
      const noMail = { sendOtp: async () => undefined };
      return new OtpService(store, noMail).prepare(email, "Ita", ip);
    });
  }

  async function freshCode(): Promise<string> {
    await prisma.emailOtp.deleteMany({});
    const prev = process.env.AUTH_OTP_FIXED_CODE;
    process.env.AUTH_OTP_FIXED_CODE = "135790";
    try {
      const { otp } = service();
      await otp.deliver(await prepareInTx(EMAIL));
    } finally {
      if (prev === undefined) delete process.env.AUTH_OTP_FIXED_CODE;
      else process.env.AUTH_OTP_FIXED_CODE = prev;
    }
    return "135790";
  }

  it("dois verifies certos simultâneos geram exatamente um sucesso", async () => {
    const code = await freshCode();
    const { otp } = service();
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => otp.verify(EMAIL, code)),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("tentativas erradas persistem e travam o certo com 429", async () => {
    const code = await freshCode();
    const { otp } = service();
    await Promise.allSettled(
      Array.from({ length: 8 }, () => otp.verify(EMAIL, "000000")),
    );
    const row = await prisma.emailOtp.findFirst({ where: { email: EMAIL } });
    expect(row?.attempts).toBe(5);
    const err = await otp.verify(EMAIL, code).catch((e: unknown) => e);
    expect((err as HttpException).getStatus()).toBe(429);
  });

  it("20 pedidos paralelos do mesmo e-mail: o lock deixa passar um só", async () => {
    await prisma.emailOtp.deleteMany({});
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () => prepareInTx("par@example.com")),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(
      await prisma.emailOtp.count({ where: { email: "par@example.com" } }),
    ).toBe(1);
  });

  it("pedidos paralelos do mesmo IP não passam do teto por IP", async () => {
    await prisma.emailOtp.deleteMany({});
    const prev = process.env.AUTH_OTP_MAX_PER_IP_WINDOW;
    process.env.AUTH_OTP_MAX_PER_IP_WINDOW = "3";
    try {
      const results = await Promise.allSettled(
        Array.from({ length: 10 }, (_, i) =>
          prepareInTx(`ip${i}@example.com`, "198.51.100.20"),
        ),
      );
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    } finally {
      if (prev === undefined) delete process.env.AUTH_OTP_MAX_PER_IP_WINDOW;
      else process.env.AUTH_OTP_MAX_PER_IP_WINDOW = prev;
    }
  });
});
