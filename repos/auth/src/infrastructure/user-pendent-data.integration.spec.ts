import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { PrismaPg } from "@prisma/adapter-pg";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Pool } from "pg";
import { PrismaClient } from "../../generated/prisma/client";
import { AuthUserStatus } from "src/domain/model/auth-user-status.enum";
import { DocumentTakenError } from "src/domain/repositories/user.repository";
import { UserPrismaRepository } from "./repositories/user-prisma.repository";

/**
 * CPF e telefone contra o Postgres real (US-33a, ADR-018). Gate local: só com
 * OUTBOX_IT_DATABASE_URL.
 */
const DATABASE_URL = process.env.OUTBOX_IT_DATABASE_URL;
const SCHEMA = `auth_user_it_${process.pid}`;
const CPF = "52998224725";
const OTHER_CPF = "11144477735";
const PHONE = "11987654321";

let prisma: PrismaClient;
let pool: Pool;
let repo: UserPrismaRepository;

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
  repo = new UserPrismaRepository(prisma);
});

afterAll(async () => {
  if (!DATABASE_URL) return;
  await runScript(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
  await prisma.$disconnect();
  await pool.end();
});

let seq = 0;
async function newUser() {
  seq += 1;
  return repo.upsertByEmail({ email: `u${seq}@example.com`, name: "Cliente" });
}

describe.skipIf(!DATABASE_URL)("dados pendentes (integração, Postgres)", () => {
  it("usuário novo nasce PENDENT e sem dados", async () => {
    const user = await newUser();
    expect(user.status).toBe(AuthUserStatus.PENDENT);
    expect(user.document).toBeNull();
    expect(user.phone).toBeNull();
  });

  it("vários usuários sem CPF convivem com o índice único", async () => {
    await newUser();
    await newUser();
    const count = await prisma.user.count({ where: { document: null } });
    expect(count).toBeGreaterThanOrEqual(2);
  });

  it("completa uma vez; reenvio devolve ALREADY_COMPLETED", async () => {
    const user = await newUser();
    const input = { id: user.id, document: CPF, phone: PHONE };
    expect(await repo.completePendentData(input)).toBe("COMPLETED");
    const saved = await repo.findById(user.id);
    expect(saved).toMatchObject({
      document: CPF,
      phone: PHONE,
      status: AuthUserStatus.READY,
    });
    expect(await repo.completePendentData(input)).toBe("ALREADY_COMPLETED");
  });

  it("CPF de outra conta lança DocumentTakenError sem o CPF na mensagem", async () => {
    const user = await newUser();
    const error = await repo
      .completePendentData({ id: user.id, document: CPF, phone: PHONE })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DocumentTakenError);
    expect(String((error as Error).message)).not.toContain(CPF);
    expect((await repo.findById(user.id))?.document).toBeNull();
  });

  it("dois envios concorrentes do mesmo usuário: só um grava", async () => {
    const user = await newUser();
    const outcomes = await Promise.allSettled([
      repo.completePendentData({
        id: user.id,
        document: OTHER_CPF,
        phone: PHONE,
      }),
      repo.completePendentData({
        id: user.id,
        document: "39053344705",
        phone: PHONE,
      }),
    ]);
    const completed = outcomes.filter(
      (o) => o.status === "fulfilled" && o.value === "COMPLETED",
    );
    expect(completed).toHaveLength(1);
  });

  it("o CHECK recusa CPF fora do formato", async () => {
    const user = await newUser();
    const error = await prisma.user
      .update({ where: { id: user.id }, data: { document: "123" } })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
  });

  it("id inexistente devolve null", async () => {
    expect(await repo.findById(999_999)).toBeNull();
  });
});

describe.skipIf(!DATABASE_URL)(
  "backfill da migration (integração, Postgres)",
  () => {
    const BACKFILL_SCHEMA = `auth_backfill_it_${process.pid}`;

    it("usuário READY sem CPF de antes da migration vira PENDENT", async () => {
      const dir = join(__dirname, "../../prisma/migrations");
      const sql = (m: string) =>
        readFileSync(join(dir, m, "migration.sql"), "utf8");
      // O DROP fica no finally de tudo: o schema some mesmo se a migration falhar.
      try {
        await runScript(
          `CREATE SCHEMA "${BACKFILL_SCHEMA}"; SET search_path TO "${BACKFILL_SCHEMA}";\n` +
            sql("20260811043500_init") +
            sql("20261218120000_email_otp_request_ip") +
            `INSERT INTO "User" (email, name, status, "updatedAt") VALUES ('velho@example.com', 'Velho', 'READY', now());`,
        );
        await runScript(
          `SET search_path TO "${BACKFILL_SCHEMA}";\n` +
            sql("20261219130000_user_pendent_data"),
        );
        const client = await pool.connect();
        try {
          const { rows } = await client.query(
            `SELECT status FROM "${BACKFILL_SCHEMA}"."User" WHERE email = 'velho@example.com'`,
          );
          expect(rows[0].status).toBe("PENDENT");
        } finally {
          client.release();
        }
      } finally {
        await runScript(`DROP SCHEMA IF EXISTS "${BACKFILL_SCHEMA}" CASCADE`);
      }
    });
  },
);
