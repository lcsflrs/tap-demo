import { describe, it, beforeEach, afterEach, expect, jest } from 'bun:test';
import { Logger } from '@nestjs/common';
import type { KernelPrismaClient } from '../prisma/prisma-delegates';
import { OutboxStatusValues } from '../prisma/prisma-delegates';
import { RabbitmqService } from '../rabbitmq/rabbitmq.service';
import type { ShutdownCoordinator } from '../shutdown/shutdown-coordinator';
import { UnroutableMessageError } from '../rabbitmq/unroutable-message.error';
import { OutboxWorkerService } from './outbox-worker.service';

type MockFn = ReturnType<typeof jest.fn>;

type MockPrisma = {
  $transaction: MockFn;
  $queryRawUnsafe: MockFn;
  $executeRawUnsafe: MockFn;
  messageOutbox: { update: MockFn; updateMany: MockFn };
};

type MockRabbit = { publish: MockFn };

function makePrisma(): MockPrisma {
  const prisma: MockPrisma = {
    $transaction: jest.fn(),
    $queryRawUnsafe: jest.fn(async () => []),
    $executeRawUnsafe: jest.fn(async () => 0),
    messageOutbox: {
      update: jest.fn(async () => ({})),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
  };
  prisma.$transaction.mockImplementation(
    (fn: (tx: MockPrisma) => Promise<unknown>) => fn(prisma),
  );
  return prisma;
}

/** Faz o claim devolver os lotes na ordem dada (depois, lote vazio). */
function claims(prisma: MockPrisma, ...batches: unknown[][]): void {
  const queue = [...batches];
  prisma.$queryRawUnsafe.mockImplementation(async (sql: string) =>
    sql.includes('pg_advisory_xact_lock') ? [] : (queue.shift() ?? []),
  );
}

function claimCalls(prisma: MockPrisma): unknown[][] {
  return prisma.$queryRawUnsafe.mock.calls.filter(
    (call) => !(call[0] as string).includes('pg_advisory_xact_lock'),
  );
}

let seq = 0;
function claimedRow(overrides: Partial<Record<string, unknown>> = {}) {
  seq += 1;
  return {
    id: `outbox-${seq}`,
    routingKey: 'order.created',
    envelope: { eventId: `evt-${seq}`, aggregateId: `agg-${seq}` },
    attempts: 0,
    correlationId: `corr-${seq}`,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, seq)),
    ...overrides,
  };
}

const ENV_KEYS = [
  'OUTBOX_WORKER_ENABLED',
  'OUTBOX_POLL_MS',
  'OUTBOX_BATCH_SIZE',
  'OUTBOX_MAX_ATTEMPTS',
  'OUTBOX_SHUTDOWN_DRAIN_MS',
  'OUTBOX_POST_PUBLISH_BACKOFF_MS',
  'OUTBOX_PUBLISH_CONCURRENCY',
  'OUTBOX_CLAIM_TIMEOUT_MS',
  'OUTBOX_OPTIONAL_ROUTING_KEYS',
  'OUTBOX_UNROUTABLE_BACKOFF_MS',
  'OUTBOX_UNROUTABLE_MAX_AGE_MS',
] as const;

function withEnv(
  env: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>,
): void {
  for (const key of ENV_KEYS) {
    if (key in env) {
      const value = env[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function snapshotEnv(): Record<string, string | undefined> {
  const snap: Record<string, string | undefined> = {};
  for (const key of ENV_KEYS) snap[key] = process.env[key];
  return snap;
}

function restoreEnv(snap: Record<string, string | undefined>): void {
  for (const key of ENV_KEYS) {
    if (snap[key] === undefined) delete process.env[key];
    else process.env[key] = snap[key];
  }
}

describe('OutboxWorkerService', () => {
  let envSnap: Record<string, string | undefined>;
  let prisma: MockPrisma;
  let rabbit: MockRabbit;

  beforeEach(() => {
    envSnap = snapshotEnv();
    withEnv({
      OUTBOX_WORKER_ENABLED: 'true',
      OUTBOX_POLL_MS: '999999',
      OUTBOX_BATCH_SIZE: '10',
      OUTBOX_MAX_ATTEMPTS: '3',
      OUTBOX_SHUTDOWN_DRAIN_MS: '200',
      OUTBOX_POST_PUBLISH_BACKOFF_MS: '0,0,0',
      OUTBOX_PUBLISH_CONCURRENCY: '4',
      OUTBOX_CLAIM_TIMEOUT_MS: '60000',
    });
    prisma = makePrisma();
    rabbit = { publish: jest.fn(async () => undefined) };
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    restoreEnv(envSnap);
  });

  function buildWorker(schema = 'orders'): OutboxWorkerService {
    return new OutboxWorkerService(
      prisma as unknown as KernelPrismaClient,
      rabbit as unknown as RabbitmqService,
      { schema },
    );
  }

  function dispatch(worker: OutboxWorkerService): Promise<void> {
    return (
      worker as unknown as { dispatchPending(): Promise<void> }
    ).dispatchPending();
  }

  function instanceIdOf(worker: OutboxWorkerService): string {
    return (worker as unknown as { instanceId: string }).instanceId;
  }

  describe('claim', () => {
    it('reserva o lote numa transação com advisory lock e SKIP LOCKED', async () => {
      claims(prisma, []);
      const worker = buildWorker('payment');

      await dispatch(worker);

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      const [lockSql, lockKey] = prisma.$queryRawUnsafe.mock.calls[0];
      expect(lockSql).toContain('pg_advisory_xact_lock');
      expect(lockKey).toBe('tap-outbox-claim:payment');
      const [sql, instanceId, limit] = claimCalls(prisma)[0] as [
        string,
        string,
        number,
      ];
      expect(sql).toContain('"payment"."MessageOutbox"');
      expect(sql).toContain('FOR UPDATE SKIP LOCKED');
      expect(sql).toContain("h.status = 'CLAIMED'");
      expect(sql).toContain("SET status = 'CLAIMED'");
      expect(instanceId).toBe(instanceIdOf(worker));
      expect(limit).toBe(10);
    });

    it('pula linhas devolvidas ainda dentro do backoff', async () => {
      withEnv({
        OUTBOX_UNROUTABLE_BACKOFF_MS: '7000',
        OUTBOX_UNROUTABLE_MAX_AGE_MS: '90000',
      });
      claims(prisma, []);

      await dispatch(buildWorker());

      const [sql, , , backoffMs, maxAgeMs] = claimCalls(prisma)[0] as [
        string,
        string,
        number,
        number,
        number,
      ];
      expect(sql).toContain('c."claimedAt" IS NULL');
      // A linha em backoff segura o resto do fluxo (ordem por correlationId).
      expect(sql).toContain('h.status = \'PENDING\' AND h."claimedAt" >');
      expect(sql).toContain('(h."createdAt", h.id) < (c."createdAt", c.id)');
      expect(sql).toContain('AS "wasUnroutable"');
      expect(sql).toContain("$3::int * interval '1 millisecond'");
      expect(sql).toContain('AS "unroutableExpired"');
      expect(backoffMs).toBe(7000);
      expect(maxAgeMs).toBe(90000);
    });

    it('recusa nome de schema que não é identificador simples', () => {
      expect(() => buildWorker('orders"; DROP TABLE x; --')).toThrow(
        /Invalid Postgres schema/,
      );
    });

    it('roda o reaper antes do claim com o timeout configurado', async () => {
      withEnv({ OUTBOX_CLAIM_TIMEOUT_MS: '30000' });
      prisma.$executeRawUnsafe.mockResolvedValueOnce(2);
      claims(prisma, []);

      await dispatch(buildWorker());

      const [sql, timeout] = prisma.$executeRawUnsafe.mock.calls[0];
      expect(sql).toContain("SET status = 'PENDING'");
      expect(sql).toContain("WHERE status = 'CLAIMED'");
      expect(timeout).toBe(30000);
      expect(Logger.prototype.warn).toHaveBeenCalledWith(
        expect.stringContaining('returned 2 orphan claim(s)'),
      );
    });

    it('segue para o claim mesmo se o reaper falhar', async () => {
      prisma.$executeRawUnsafe.mockRejectedValueOnce(new Error('db hiccup'));
      const row = claimedRow();
      claims(prisma, [row]);

      await dispatch(buildWorker());

      expect(rabbit.publish).toHaveBeenCalledTimes(1);
    });

    it('aceita envelope devolvido como texto pelo driver', async () => {
      const row = claimedRow({ envelope: '{"eventId":"evt-x"}' });
      claims(prisma, [row]);

      await dispatch(buildWorker());

      expect(rabbit.publish).toHaveBeenCalledWith(
        row.routingKey,
        { eventId: 'evt-x' },
        { mandatory: true },
      );
    });
    it('envelope ilegível vira falha daquela linha e não trava o lote', async () => {
      const bad = claimedRow({ envelope: '{not json' });
      const good = claimedRow();
      claims(prisma, [bad, good]);

      await dispatch(buildWorker());

      expect(rabbit.publish).toHaveBeenCalledTimes(1);
      expect(rabbit.publish).toHaveBeenCalledWith(
        good.routingKey,
        good.envelope,
        { mandatory: true },
      );
      const failure = prisma.messageOutbox.updateMany.mock.calls[0][0] as {
        where: { id: string };
        data: { attempts: number; status: string };
      };
      expect(failure.where.id).toBe(bad.id);
      expect(failure.data.attempts).toBe(1);
      expect(failure.data.status).toBe(OutboxStatusValues.PENDING);
    });
  });

  describe('happy path', () => {
    it('publica no broker e marca PUBLISHED limpando o claim', async () => {
      const row = claimedRow();
      claims(prisma, [row]);

      await dispatch(buildWorker());

      expect(rabbit.publish).toHaveBeenCalledWith(
        row.routingKey,
        row.envelope,
        { mandatory: true },
      );
      expect(prisma.messageOutbox.update).toHaveBeenCalledWith({
        where: { id: row.id },
        data: expect.objectContaining({
          status: OutboxStatusValues.PUBLISHED,
          publishedAt: expect.any(Date),
          lastError: null,
          claimedBy: null,
          claimedAt: null,
        }),
      });
    });

    it('publica o mesmo fluxo em ordem de createdAt mesmo com RETURNING embaralhado', async () => {
      const a = claimedRow({ correlationId: 'flow' });
      const b = claimedRow({ correlationId: 'flow' });
      const c = claimedRow({ correlationId: 'flow' });
      claims(prisma, [c, a, b]);

      await dispatch(buildWorker());

      const published = rabbit.publish.mock.calls.map(
        (call) => (call[1] as { eventId: string }).eventId,
      );
      expect(published).toEqual([
        (a.envelope as { eventId: string }).eventId,
        (b.envelope as { eventId: string }).eventId,
        (c.envelope as { eventId: string }).eventId,
      ]);
    });
  });

  describe('concorrência dentro do lote', () => {
    it('publica grupos distintos em paralelo até o limite e cada grupo em sequência', async () => {
      withEnv({ OUTBOX_PUBLISH_CONCURRENCY: '2' });
      const rows = [
        claimedRow({ correlationId: 'x' }),
        claimedRow({ correlationId: 'y' }),
        claimedRow({ correlationId: 'z' }),
        claimedRow({ correlationId: 'x' }),
      ];
      claims(prisma, rows);
      let inFlight = 0;
      let maxInFlight = 0;
      const inFlightByFlow = new Map<string, number>();
      let flowOverlap = false;
      rabbit.publish.mockImplementation(async (_rk: string, env: unknown) => {
        const flow = rows.find((r) => r.envelope === env)!.correlationId;
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        const current = (inFlightByFlow.get(flow) ?? 0) + 1;
        if (current > 1) flowOverlap = true;
        inFlightByFlow.set(flow, current);
        await new Promise((r) => setTimeout(r, 5));
        inFlightByFlow.set(flow, current - 1);
        inFlight -= 1;
      });

      await dispatch(buildWorker());

      expect(rabbit.publish).toHaveBeenCalledTimes(4);
      expect(maxInFlight).toBe(2);
      expect(flowOverlap).toBe(false);
    });
  });

  describe('roteamento obrigatório', () => {
    it('publica com mandatory por padrão', async () => {
      const row = claimedRow();
      claims(prisma, [row]);

      await dispatch(buildWorker());

      expect(rabbit.publish).toHaveBeenCalledWith(
        row.routingKey,
        row.envelope,
        { mandatory: true },
      );
    });

    it('routing keys opcionais (exatas ou prefixo .*) saem sem mandatory', async () => {
      withEnv({
        OUTBOX_OPTIONAL_ROUTING_KEYS: ' order.completed, operation.*, bar.# ',
      });
      const rows = [
        claimedRow({ routingKey: 'order.completed' }),
        claimedRow({ routingKey: 'operation.seller-selected' }),
        claimedRow({ routingKey: 'bar.activated-for-charging' }),
        claimedRow({ routingKey: 'order.created' }),
        claimedRow({ routingKey: 'operational.x' }),
      ];
      claims(prisma, rows);

      await dispatch(buildWorker());

      const mandatoryByKey = Object.fromEntries(
        rabbit.publish.mock.calls.map((c) => [c[0], c[2].mandatory]),
      );
      expect(mandatoryByKey).toEqual({
        'order.completed': false,
        'operation.seller-selected': false,
        'bar.activated-for-charging': false,
        'order.created': true,
        'operational.x': true,
      });
    });

    it('mensagem devolvida conta tentativa, marca o backoff e fica PENDING mesmo acima do máximo', async () => {
      withEnv({ OUTBOX_MAX_ATTEMPTS: '3' });
      const row = claimedRow({ attempts: 5, unroutableExpired: false });
      claims(prisma, [row]);
      rabbit.publish.mockRejectedValueOnce(
        new UnroutableMessageError(row.routingKey, '312 NO_ROUTE'),
      );
      const worker = buildWorker();

      await dispatch(worker);

      // Backoff gravado com o relógio do banco, o mesmo que o claim compara.
      expect(prisma.messageOutbox.updateMany).not.toHaveBeenCalled();
      const [sql, id, owner, attempts, lastError] =
        prisma.$executeRawUnsafe.mock.calls.find((c) =>
          String(c[0]).includes('"lastError"'),
        )! as [string, string, string, number, string];
      expect(sql).toContain("status = 'PENDING'");
      expect(sql).toContain(
        `"claimedAt" = (clock_timestamp() AT TIME ZONE 'UTC')`,
      );
      expect(sql).toContain(`"claimedBy" = $2`);
      expect(sql).toContain("status = 'CLAIMED'");
      expect(id).toBe(row.id);
      expect(owner).toBe(instanceIdOf(worker));
      expect(attempts).toBe(6);
      expect(lastError).toContain('No queue bound');
    });

    it('avisa (warn) só na primeira devolução da linha, com o eventId', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn');
      const first = claimedRow({ attempts: 3, wasUnroutable: false });
      const again = claimedRow({ attempts: 4, wasUnroutable: true });
      claims(prisma, [first, again]);
      rabbit.publish.mockImplementation(async (rk: string) => {
        throw new UnroutableMessageError(rk, '312 NO_ROUTE');
      });

      await dispatch(buildWorker());

      const warned = warn.mock.calls.map((c) => String(c[0]));
      expect(warned.filter((m) => m.includes(first.id))).toHaveLength(1);
      expect(
        warned.some((m) => m.includes(String(first.envelope.eventId))),
      ).toBe(true);
      expect(warned.some((m) => m.includes(again.id))).toBe(false);
    });

    it('mensagem devolvida além da idade máxima vai a FAILED', async () => {
      const row = claimedRow({ unroutableExpired: true });
      claims(prisma, [row]);
      rabbit.publish.mockRejectedValueOnce(
        new UnroutableMessageError(row.routingKey, '312 NO_ROUTE'),
      );

      await dispatch(buildWorker());

      const call = prisma.messageOutbox.updateMany.mock.calls[0][0] as {
        data: { status: string; claimedAt: Date | null };
      };
      expect(call.data.status).toBe(OutboxStatusValues.FAILED);
      expect(call.data.claimedAt).toBeNull();
    });
  });

  describe('falha de envio', () => {
    it('devolve a PENDING com attempts+1, só se ainda for o dono do claim', async () => {
      const row = claimedRow({ attempts: 0 });
      claims(prisma, [row]);
      rabbit.publish.mockRejectedValueOnce(new Error('broker down'));
      const worker = buildWorker();

      await dispatch(worker);

      expect(prisma.messageOutbox.updateMany).toHaveBeenCalledWith({
        where: {
          id: row.id,
          claimedBy: instanceIdOf(worker),
          status: OutboxStatusValues.CLAIMED,
        },
        data: {
          attempts: 1,
          lastError: 'broker down',
          status: OutboxStatusValues.PENDING,
          claimedBy: null,
          claimedAt: null,
        },
      });
    });

    it('marca FAILED ao atingir maxAttempts', async () => {
      withEnv({ OUTBOX_MAX_ATTEMPTS: '3' });
      const row = claimedRow({ attempts: 2 });
      claims(prisma, [row]);
      rabbit.publish.mockRejectedValueOnce(new Error('still failing'));

      await dispatch(buildWorker());

      const call = prisma.messageOutbox.updateMany.mock.calls[0][0] as {
        data: { status: string; attempts: number };
      };
      expect(call.data.status).toBe(OutboxStatusValues.FAILED);
      expect(call.data.attempts).toBe(3);
    });

    it('para o grupo no primeiro erro e devolve o resto sem contar tentativa', async () => {
      const a = claimedRow({ correlationId: 'flow' });
      const b = claimedRow({ correlationId: 'flow' });
      const c = claimedRow({ correlationId: 'flow' });
      claims(prisma, [a, b, c]);
      rabbit.publish.mockRejectedValueOnce(new Error('broker down'));
      const worker = buildWorker();

      await dispatch(worker);

      expect(rabbit.publish).toHaveBeenCalledTimes(1);
      expect(prisma.messageOutbox.updateMany).toHaveBeenLastCalledWith({
        where: {
          id: { in: [b.id, c.id] },
          claimedBy: instanceIdOf(worker),
          status: OutboxStatusValues.CLAIMED,
        },
        data: {
          status: OutboxStatusValues.PENDING,
          claimedBy: null,
          claimedAt: null,
        },
      });
    });

    it('se o update da falha também falhar, loga e segue em frente', async () => {
      claims(prisma, [claimedRow()]);
      rabbit.publish.mockRejectedValueOnce(new Error('publish boom'));
      prisma.messageOutbox.updateMany.mockRejectedValueOnce(
        new Error('db boom'),
      );

      await expect(dispatch(buildWorker())).resolves.toBeUndefined();
      expect(Logger.prototype.error).toHaveBeenCalled();
    });
  });

  describe('retry pós-publish', () => {
    it('recupera se o update falhar e depois passar', async () => {
      claims(prisma, [claimedRow()]);
      prisma.messageOutbox.update
        .mockRejectedValueOnce(new Error('deadlock'))
        .mockResolvedValueOnce({});

      await dispatch(buildWorker());

      expect(rabbit.publish).toHaveBeenCalledTimes(1);
      expect(prisma.messageOutbox.update).toHaveBeenCalledTimes(2);
      for (const call of prisma.messageOutbox.update.mock.calls) {
        expect(call[0].data.status).toBe(OutboxStatusValues.PUBLISHED);
      }
      expect(Logger.prototype.warn).toHaveBeenCalledWith(
        expect.stringContaining('marked PUBLISHED after 1 retries'),
      );
    });

    it('desiste após esgotar retries e deixa a linha para o reaper', async () => {
      claims(prisma, [claimedRow()]);
      prisma.messageOutbox.update.mockRejectedValue(new Error('db down'));

      await dispatch(buildWorker());

      expect(prisma.messageOutbox.update).toHaveBeenCalledTimes(4);
      expect(prisma.messageOutbox.updateMany).not.toHaveBeenCalled();
      expect(Logger.prototype.error).toHaveBeenCalledWith(
        expect.stringContaining('published to broker but DB update failed'),
        expect.anything(),
      );
    });

    it('publica apenas UMA vez mesmo quando o update falha várias vezes', async () => {
      claims(prisma, [claimedRow()]);
      prisma.messageOutbox.update.mockRejectedValue(new Error('db down'));

      await dispatch(buildWorker());

      expect(rabbit.publish).toHaveBeenCalledTimes(1);
    });
  });

  describe('claim envelhecido', () => {
    it('solta o resto do grupo depois de metade do timeout do claim', async () => {
      withEnv({ OUTBOX_CLAIM_TIMEOUT_MS: '20' });
      const a = claimedRow({ correlationId: 'flow' });
      const b = claimedRow({ correlationId: 'flow' });
      claims(prisma, [a, b]);
      rabbit.publish.mockImplementationOnce(
        () => new Promise((r) => setTimeout(r, 30)),
      );

      await dispatch(buildWorker());

      expect(rabbit.publish).toHaveBeenCalledTimes(1);
      const release = prisma.messageOutbox.updateMany.mock.calls.at(-1)![0] as {
        where: { id: { in: string[] } };
      };
      expect(release.where.id).toEqual({ in: [b.id] });
    });
  });

  describe('controlo de execução', () => {
    it('respeita OUTBOX_WORKER_ENABLED=false', async () => {
      withEnv({ OUTBOX_WORKER_ENABLED: 'false' });
      const worker = buildWorker();
      worker.onApplicationBootstrap();

      await dispatch(worker);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('não corre dois dispatchs em paralelo', async () => {
      let resolveFirst: (v: number) => void = () => undefined;
      const firstReap = new Promise<number>((resolve) => {
        resolveFirst = resolve;
      });
      prisma.$executeRawUnsafe.mockReturnValueOnce(firstReap);

      const worker = buildWorker();
      const p1 = dispatch(worker);
      const p2 = dispatch(worker);

      await p2;
      expect(prisma.$executeRawUnsafe).toHaveBeenCalledTimes(1);

      resolveFirst(0);
      await p1;
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it('drain aguarda a iteração em curso e devolve os próprios claims', async () => {
      let resolvePublish: () => void = () => undefined;
      const publishPromise = new Promise<void>((r) => {
        resolvePublish = r;
      });
      claims(prisma, [claimedRow()]);
      rabbit.publish.mockReturnValueOnce(publishPromise);

      const worker = buildWorker();
      const inflight = dispatch(worker);
      await new Promise((r) => setTimeout(r, 5));

      const destroyPromise = worker.drain();
      let destroyed = false;
      void destroyPromise.then(() => {
        destroyed = true;
      });

      await new Promise((r) => setImmediate(r));
      expect(destroyed).toBe(false);

      resolvePublish();
      await inflight;
      await destroyPromise;
      expect(prisma.messageOutbox.updateMany).toHaveBeenLastCalledWith({
        where: {
          claimedBy: instanceIdOf(worker),
          status: OutboxStatusValues.CLAIMED,
        },
        data: {
          status: OutboxStatusValues.PENDING,
          claimedBy: null,
          claimedAt: null,
        },
      });
    });

    it('drain respeita timeout se demorar demais', async () => {
      withEnv({ OUTBOX_SHUTDOWN_DRAIN_MS: '50' });
      const never = new Promise<void>(() => undefined);
      claims(prisma, [claimedRow()]);
      rabbit.publish.mockReturnValueOnce(never);

      const worker = buildWorker();
      void dispatch(worker);
      await new Promise((r) => setTimeout(r, 5));

      const start = Date.now();
      await worker.drain();
      const elapsed = Date.now() - start;

      expect(elapsed).toBeGreaterThanOrEqual(45);
      expect(Logger.prototype.warn).toHaveBeenCalledWith(
        expect.stringContaining('Outbox drain timeout'),
      );
    });

    it('drain respeita o prazo do coordenador quando ele é menor', async () => {
      withEnv({ OUTBOX_SHUTDOWN_DRAIN_MS: '5000' });
      claims(prisma, [claimedRow()]);
      rabbit.publish.mockReturnValueOnce(new Promise<void>(() => undefined));
      const worker = buildWorker();
      void dispatch(worker);
      await new Promise((r) => setTimeout(r, 5));

      const start = Date.now();
      await worker.drain(Date.now() + 60);

      expect(Date.now() - start).toBeLessThan(1000);
    });

    it('se registra no coordenador de shutdown ao subir', () => {
      withEnv({ OUTBOX_WORKER_ENABLED: 'false' });
      const register = jest.fn();
      const worker = new OutboxWorkerService(
        prisma as unknown as KernelPrismaClient,
        rabbit as unknown as RabbitmqService,
        { schema: 'orders' },
        { register } as unknown as ShutdownCoordinator,
      );

      worker.onApplicationBootstrap();

      expect(register).toHaveBeenCalledWith('outbox', expect.any(Function));
    });
  });
});
