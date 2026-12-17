import { afterAll, beforeAll, describe, expect, it, jest } from 'bun:test';
import { Logger } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import {
  OutboxWorkerService,
  type RabbitmqService,
  UnroutableMessageError,
} from '@tap/kernel/infrastructure';
import { PrismaClient } from '../../generated/prisma/client';

/**
 * Prova o claim da outbox (US-13) contra o Postgres real, com duas instâncias
 * do worker sobre a mesma tabela. O CI não sobe Postgres: roda só com
 * OUTBOX_IT_DATABASE_URL (ex.: o Postgres do compose, sem `?schema=`).
 */
const DATABASE_URL = process.env.OUTBOX_IT_DATABASE_URL;
const SCHEMA = `outbox_it_${process.pid}`;
const T = `"${SCHEMA}"."MessageOutbox"`;

const ENV_KEYS = [
  'OUTBOX_BATCH_SIZE',
  'OUTBOX_POST_PUBLISH_BACKOFF_MS',
  'OUTBOX_PUBLISH_CONCURRENCY',
  'OUTBOX_CLAIM_TIMEOUT_MS',
  'OUTBOX_UNROUTABLE_BACKOFF_MS',
  'OUTBOX_UNROUTABLE_MAX_AGE_MS',
] as const;

type Published = { eventId: string; correlationId: string; seq: number };

let admin: PrismaClient;
const clients: PrismaClient[] = [];
const pools: Pool[] = [];

// No nível do arquivo: dentro de `describe.skipIf`, o afterAll do Bun 1.2
// não conseguia mais usar o client.
afterAll(async () => {
  if (!DATABASE_URL) return;
  await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
  await Promise.all(clients.map((c) => c.$disconnect()));
  await Promise.all(pools.map((pool) => pool.end()));
  jest.restoreAllMocks();
  for (const key of ENV_KEYS) delete process.env[key];
});

describe.skipIf(!DATABASE_URL)('Outbox claim (integração, Postgres)', () => {
  /** Um pool por "réplica"; fechado no fim, porque o $disconnect não o encerra. */
  function client(): PrismaClient {
    const pool = new Pool({ connectionString: DATABASE_URL! });
    pools.push(pool);
    const c = new PrismaClient({
      adapter: new PrismaPg(pool, { schema: SCHEMA }),
    });
    clients.push(c);
    return c;
  }

  function worker(prisma: PrismaClient, published: Published[]) {
    const rabbit = {
      publish: async (_rk: string, envelope: Record<string, unknown>) => {
        expect(typeof envelope).toBe('object');
        await new Promise((r) => setTimeout(r, Math.random() * 3));
        published.push({
          eventId: envelope.eventId as string,
          correlationId: envelope.correlationId as string,
          seq: published.length,
        });
      },
    } as unknown as RabbitmqService;
    return new OutboxWorkerService(prisma as never, rabbit, { schema: SCHEMA });
  }

  function dispatch(w: OutboxWorkerService): Promise<void> {
    return (
      w as unknown as { dispatchPending(): Promise<void> }
    ).dispatchPending();
  }

  async function insert(rows: number, flows: number, offsetMs = 0) {
    await admin.$executeRawUnsafe(
      `INSERT INTO ${T} (id, "routingKey", envelope, status, attempts, "correlationId", "createdAt")
       SELECT 'r-' || g || '-' || $3::int,
              'test.happened',
              jsonb_build_object('eventId', 'e-' || g || '-' || $3::int,
                                 'correlationId', 'flow-' || (g % $2::int),
                                 'aggregateId', 'agg-' || (g % $2::int)),
              'PENDING', 0, 'flow-' || (g % $2::int),
              TIMESTAMP '2026-01-01' + (g + $3::int) * INTERVAL '1 millisecond'
         FROM generate_series(1, $1::int) g`,
      rows,
      flows,
      offsetMs,
    );
  }

  async function statusCount(status: string): Promise<number> {
    const [{ n }] = await admin.$queryRawUnsafe<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM ${T} WHERE status::text = $1`,
      status,
    );
    return n;
  }

  beforeAll(async () => {
    process.env.OUTBOX_BATCH_SIZE = '25';
    process.env.OUTBOX_UNROUTABLE_BACKOFF_MS = '5000';
    process.env.OUTBOX_UNROUTABLE_MAX_AGE_MS = '600000';
    process.env.OUTBOX_POST_PUBLISH_BACKOFF_MS = '0';
    process.env.OUTBOX_PUBLISH_CONCURRENCY = '4';
    process.env.OUTBOX_CLAIM_TIMEOUT_MS = '60000';
    for (const level of ['log', 'warn', 'debug', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
    admin = client();
    await admin.$executeRawUnsafe(`CREATE SCHEMA "${SCHEMA}"`);
    await admin.$executeRawUnsafe(
      `CREATE TYPE "${SCHEMA}"."OutboxStatus" AS ENUM ('PENDING','CLAIMED','PUBLISHED','FAILED')`,
    );
    await admin.$executeRawUnsafe(
      `CREATE TABLE ${T} (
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
  });

  it('duas instâncias publicam cada linha exatamente uma vez, em ordem por fluxo', async () => {
    await insert(200, 40);
    const published: Published[] = [];
    const a = worker(client(), published);
    const b = worker(client(), published);

    for (
      let round = 0;
      round < 40 && (await statusCount('PENDING')) > 0;
      round++
    ) {
      await Promise.all([dispatch(a), dispatch(b)]);
    }

    expect(await statusCount('PUBLISHED')).toBe(200);
    const perEvent = new Map<string, number>();
    for (const p of published) {
      perEvent.set(p.eventId, (perEvent.get(p.eventId) ?? 0) + 1);
    }
    expect(perEvent.size).toBe(200);
    expect([...perEvent.values()].every((n) => n === 1)).toBe(true);

    // Dentro de um fluxo, a publicação segue o createdAt (g crescente).
    const byFlow = new Map<string, number[]>();
    for (const p of published) {
      const g = Number(p.eventId.split('-')[1]);
      byFlow.set(p.correlationId, [...(byFlow.get(p.correlationId) ?? []), g]);
    }
    for (const gs of byFlow.values()) {
      expect(gs).toEqual([...gs].sort((x, y) => x - y));
    }
  });

  it('o reaper devolve o claim de uma réplica morta e outra o publica', async () => {
    await admin.$executeRawUnsafe(
      `INSERT INTO ${T} (id, "routingKey", envelope, status, "correlationId", "claimedBy", "claimedAt")
       VALUES ('orphan', 'test.happened', '{"eventId":"orphan","correlationId":"dead-flow"}',
               'CLAIMED', 'dead-flow', 'dead-instance',
               (now() AT TIME ZONE 'UTC') - INTERVAL '5 minutes')`,
    );
    const published: Published[] = [];

    await dispatch(worker(client(), published));

    expect(published.map((p) => p.eventId)).toEqual(['orphan']);
    expect(await statusCount('CLAIMED')).toBe(0);
  });

  it('não pega a continuação de um fluxo que outra réplica tem em mão', async () => {
    await admin.$executeRawUnsafe(
      `INSERT INTO ${T} (id, "routingKey", envelope, status, "correlationId", "claimedBy", "claimedAt", "createdAt")
       VALUES ('held', 'test.happened', '{"eventId":"held","correlationId":"busy"}',
               'CLAIMED', 'busy', 'other-instance', (now() AT TIME ZONE 'UTC'), TIMESTAMP '2026-02-01'),
              ('next', 'test.happened', '{"eventId":"next","correlationId":"busy"}',
               'PENDING', 'busy', NULL, NULL, TIMESTAMP '2026-02-01' + INTERVAL '1 second')`,
    );
    const published: Published[] = [];

    await dispatch(worker(client(), published));

    expect(published).toHaveLength(0);
    expect(await statusCount('PENDING')).toBe(1);
  });

  it('devolução: backoff entre tentativas e FAILED após a idade máxima', async () => {
    await admin.$executeRawUnsafe(
      `INSERT INTO ${T} (id, "routingKey", envelope, status, attempts, "correlationId", "createdAt")
       VALUES ('u-new', 'no.queue', '{"eventId":"u-new"}', 'PENDING', 0, 'u-flow-1',
               (now() AT TIME ZONE 'UTC')),
              ('u-old', 'no.queue', '{"eventId":"u-old"}', 'PENDING', 0, 'u-flow-2',
               (now() AT TIME ZONE 'UTC') - INTERVAL '1 hour')`,
    );
    const calls: string[] = [];
    const rabbit = {
      publish: async (
        routingKey: string,
        envelope: Record<string, unknown>,
      ) => {
        calls.push(envelope.eventId as string);
        throw new UnroutableMessageError(routingKey, '312 NO_ROUTE');
      },
    } as unknown as RabbitmqService;
    const w = new OutboxWorkerService(client() as never, rabbit, {
      schema: SCHEMA,
    });

    await dispatch(w);
    const state = () =>
      admin.$queryRawUnsafe<
        { id: string; status: string; attempts: number; backoff: boolean }[]
      >(
        `SELECT id, status::text, attempts, "claimedAt" IS NOT NULL AS backoff
           FROM ${T} WHERE id LIKE 'u-%' ORDER BY id`,
      );
    expect(await state()).toEqual([
      { id: 'u-new', status: 'PENDING', attempts: 1, backoff: true },
      { id: 'u-old', status: 'FAILED', attempts: 1, backoff: false },
    ]);

    // Dentro do backoff: não volta ao claim.
    await dispatch(w);
    expect(calls).toEqual(['u-old', 'u-new']);

    // Backoff vencido: volta.
    await admin.$executeRawUnsafe(
      `UPDATE ${T} SET "claimedAt" = "claimedAt" - INTERVAL '6 seconds' WHERE id = 'u-new'`,
    );
    await dispatch(w);
    expect(calls).toEqual(['u-old', 'u-new', 'u-new']);
    expect((await state())[0].attempts).toBe(2);
    // wasUnroutable vem do claim real: só a 1ª devolução da linha avisa.
    const warns = (Logger.prototype.warn as unknown as jest.Mock).mock.calls
      .map((c: unknown[]) => String(c[0]))
      .filter((m: string) => m.includes('u-new') && m.includes('not routable'));
    expect(warns).toHaveLength(1);
  });

  it('linha em backoff segura as mais novas do mesmo fluxo', async () => {
    await admin.$executeRawUnsafe(
      `INSERT INTO ${T} (id, "routingKey", envelope, status, attempts, "correlationId", "createdAt")
       VALUES ('o-a', 'cmd.no-queue', '{"eventId":"o-a"}', 'PENDING', 0, 'o-flow',
               (now() AT TIME ZONE 'UTC')),
              ('o-b', 'fact.ok', '{"eventId":"o-b"}', 'PENDING', 0, 'o-flow',
               (now() AT TIME ZONE 'UTC') + INTERVAL '1 millisecond')`,
    );
    let routable = false;
    const sent: string[] = [];
    const rabbit = {
      publish: async (
        routingKey: string,
        envelope: Record<string, unknown>,
      ) => {
        if (routingKey === 'cmd.no-queue' && !routable) {
          throw new UnroutableMessageError(routingKey, '312 NO_ROUTE');
        }
        sent.push(envelope.eventId as string);
      },
    } as unknown as RabbitmqService;
    const w = new OutboxWorkerService(client() as never, rabbit, {
      schema: SCHEMA,
    });

    await dispatch(w);
    await dispatch(w);
    expect(sent).toEqual([]);

    routable = true;
    await admin.$executeRawUnsafe(
      `UPDATE ${T} SET "claimedAt" = "claimedAt" - INTERVAL '6 seconds' WHERE id = 'o-a'`,
    );
    await dispatch(w);
    expect(sent).toEqual(['o-a', 'o-b']);
  });
});
