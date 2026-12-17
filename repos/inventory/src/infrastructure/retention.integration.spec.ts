import { afterAll, beforeAll, describe, expect, it, jest } from 'bun:test';
import { Logger } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import {
  RetentionService,
  outboxPublishedRetention,
  processedInboundRetention,
} from '@tap/kernel/infrastructure';
import { PrismaClient } from '../../generated/prisma/client';

/**
 * Prova a retenção (US-27) contra o Postgres real com volume sintético. Gate
 * local como o claim da US-13: roda só com OUTBOX_IT_DATABASE_URL.
 */
const DATABASE_URL = process.env.OUTBOX_IT_DATABASE_URL;
const SCHEMA = `retention_it_${process.pid}`;
const OUTBOX = `"${SCHEMA}"."MessageOutbox"`;
const DEDUPE = `"${SCHEMA}"."ProcessedInboundEvent"`;
const ENV_KEYS = ['RETENTION_BATCH_SIZE', 'RETENTION_BATCH_PAUSE_MS'] as const;
const DAY_MS = 86_400_000;

let admin: PrismaClient;
const clients: PrismaClient[] = [];
const pools: Pool[] = [];
let warn: ReturnType<typeof jest.spyOn>;

afterAll(async () => {
  if (!DATABASE_URL) return;
  await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
  await Promise.all(clients.map((c) => c.$disconnect()));
  await Promise.all(pools.map((pool) => pool.end()));
  jest.restoreAllMocks();
  for (const key of ENV_KEYS) delete process.env[key];
});

describe.skipIf(!DATABASE_URL)('Retenção (integração, Postgres)', () => {
  function client(): PrismaClient {
    const pool = new Pool({ connectionString: DATABASE_URL! });
    pools.push(pool);
    const c = new PrismaClient({
      adapter: new PrismaPg(pool, { schema: SCHEMA }),
    });
    clients.push(c);
    return c;
  }

  function retention(prisma: PrismaClient, deletes: number[] = []) {
    const raw = prisma as unknown as {
      $executeRawUnsafe: (q: string, ...v: unknown[]) => Promise<number>;
    };
    const original = raw.$executeRawUnsafe.bind(prisma);
    const spied = {
      $executeRawUnsafe: async (q: string, ...v: unknown[]) => {
        const n = await original(q, ...v);
        deletes.push(n);
        return n;
      },
      $queryRawUnsafe: (
        prisma as unknown as { $queryRawUnsafe: (q: string) => unknown }
      ).$queryRawUnsafe.bind(prisma),
    };
    const s = new RetentionService(spied as never, { schema: SCHEMA }, [
      outboxPublishedRetention(),
      processedInboundRetention(),
    ]);
    return () => (s as unknown as { runOnce(): Promise<unknown> }).runOnce();
  }

  /** Idades em dias, relativas ao relógio UTC do banco. */
  async function insertOutbox(
    prefix: string,
    rows: number,
    status: string,
    createdDaysAgo: number,
    publishedDaysAgo: number | null,
  ) {
    await admin.$executeRawUnsafe(
      `INSERT INTO ${OUTBOX} (id, "routingKey", envelope, status, "correlationId", "createdAt", "publishedAt")
       SELECT $1 || g, 'test.happened', '{}'::jsonb, $2::"${SCHEMA}"."OutboxStatus", 'flow',
              (clock_timestamp() AT TIME ZONE 'UTC') - make_interval(days => $3::int),
              CASE WHEN $4::int IS NULL THEN NULL
                   ELSE (clock_timestamp() AT TIME ZONE 'UTC') - make_interval(days => $4::int) END
         FROM generate_series(1, $5::int) g`,
      prefix,
      status,
      createdDaysAgo,
      publishedDaysAgo,
      rows,
    );
  }

  async function count(sql: string): Promise<number> {
    const [{ n }] = await admin.$queryRawUnsafe<{ n: number }[]>(sql);
    return n;
  }

  const statusCount = (status: string) =>
    count(
      `SELECT count(*)::int AS n FROM ${OUTBOX} WHERE status::text = '${status}'`,
    );

  beforeAll(async () => {
    process.env.RETENTION_BATCH_PAUSE_MS = '1';
    for (const level of ['log', 'debug', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    admin = client();
    await admin.$executeRawUnsafe(`CREATE SCHEMA "${SCHEMA}"`);
    await admin.$executeRawUnsafe(
      `CREATE TYPE "${SCHEMA}"."OutboxStatus" AS ENUM ('PENDING','CLAIMED','PUBLISHED','FAILED')`,
    );
    await admin.$executeRawUnsafe(
      `CREATE TABLE ${OUTBOX} (
         id TEXT PRIMARY KEY,
         "domainEventId" TEXT,
         "routingKey" TEXT NOT NULL,
         envelope JSONB NOT NULL,
         status "${SCHEMA}"."OutboxStatus" NOT NULL DEFAULT 'PENDING',
         attempts INTEGER NOT NULL DEFAULT 0,
         "lastError" TEXT,
         "correlationId" TEXT NOT NULL,
         "causationId" TEXT,
         "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
         "publishedAt" TIMESTAMP(3),
         "claimedBy" TEXT,
         "claimedAt" TIMESTAMP(3))`,
    );
    await admin.$executeRawUnsafe(
      `CREATE INDEX ON ${OUTBOX} (status, "createdAt")`,
    );
    await admin.$executeRawUnsafe(
      `CREATE TABLE ${DEDUPE} (
         "eventId" TEXT PRIMARY KEY,
         "eventType" TEXT NOT NULL,
         "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
    );
    await admin.$executeRawUnsafe(`CREATE INDEX ON ${DEDUPE} ("processedAt")`);
  });

  it('volume sintético: apaga só PUBLISHED além de 30 dias, em lotes limitados, e loga FAILED', async () => {
    process.env.RETENTION_BATCH_SIZE = '500';
    await insertOutbox('old-', 5000, 'PUBLISHED', 40, 40);
    // Criada há 40 dias, publicada ontem (ficou em backoff): ainda na janela.
    await insertOutbox('late-', 50, 'PUBLISHED', 40, 1);
    await insertOutbox('new-', 50, 'PUBLISHED', 2, 2);
    await insertOutbox('pend-', 30, 'PENDING', 40, null);
    await insertOutbox('claim-', 10, 'CLAIMED', 40, null);
    await insertOutbox('fail-', 20, 'FAILED', 40, null);

    const deletes: number[] = [];
    await retention(admin, deletes)();

    expect(await statusCount('PUBLISHED')).toBe(100);
    expect(await statusCount('PENDING')).toBe(30);
    expect(await statusCount('CLAIMED')).toBe(10);
    expect(await statusCount('FAILED')).toBe(20);
    const outboxDeletes = deletes.slice(0, Math.ceil(5000 / 500) + 1);
    expect(Math.max(...outboxDeletes)).toBeLessThanOrEqual(500);
    expect(outboxDeletes.reduce((a, b) => a + b, 0)).toBe(5000);
    expect(
      warn.mock.calls.some((c: unknown[]) =>
        String(c[0]).includes('20 FAILED'),
      ),
    ).toBe(true);
  });

  it('dedupe: reentrega dentro da janela continua deduplicada; fora dela é aceita', async () => {
    const now = Date.now();
    await admin.processedInboundEvent.createMany({
      data: [
        {
          eventId: 'inside',
          eventType: 't',
          processedAt: new Date(now - 13 * DAY_MS),
        },
        {
          eventId: 'outside',
          eventType: 't',
          processedAt: new Date(now - 15 * DAY_MS),
        },
      ],
    });

    await retention(admin)();

    // Mesmo SQL do PrismaProcessedInboundEventRepository.tryMarkProcessed.
    const again = (eventId: string) =>
      admin.processedInboundEvent.createMany({
        data: [{ eventId, eventType: 't' }],
        skipDuplicates: true,
      });
    expect((await again('inside')).count).toBe(0);
    expect((await again('outside')).count).toBe(1);
  });

  it('não espera linhas travadas por outra transação: apaga as livres e volta às travadas depois', async () => {
    process.env.RETENTION_BATCH_SIZE = '25';
    await admin.$executeRawUnsafe(`DELETE FROM ${OUTBOX}`);
    await insertOutbox('lk-', 100, 'PUBLISHED', 40, 40);
    const other = client();

    let release!: () => void;
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const holding = other.$transaction(
      async (tx) => {
        await tx.$queryRawUnsafe(
          `SELECT id FROM ${OUTBOX} WHERE id LIKE 'lk-%' ORDER BY id LIMIT 40 FOR UPDATE`,
        );
        locked();
        await new Promise<void>((r) => (release = r));
      },
      { timeout: 20_000 },
    );
    await isLocked;

    const started = Date.now();
    await retention(admin)();
    const elapsed = Date.now() - started;

    expect(elapsed).toBeLessThan(3000);
    expect(await statusCount('PUBLISHED')).toBe(40);

    release();
    await holding;
    await retention(admin)();
    expect(await statusCount('PUBLISHED')).toBe(0);
  });
});
