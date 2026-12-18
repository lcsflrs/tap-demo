import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test';
import { Logger } from '@nestjs/common';
import {
  outboxPublishedRetention,
  processedInboundRetention,
  type RetentionTarget,
} from './retention-target';
import { RetentionService } from './retention.service';

const ENV_KEYS = [
  'RETENTION_ENABLED',
  'RETENTION_BATCH_SIZE',
  'RETENTION_MAX_BATCHES_PER_RUN',
  'RETENTION_BATCH_PAUSE_MS',
  'RETENTION_INITIAL_DELAY_MS',
  'RETENTION_POLL_MS',
  'RETENTION_OUTBOX_PUBLISHED_DAYS',
  'RETENTION_PROCESSED_INBOUND_DAYS',
] as const;

type Prisma = {
  $executeRawUnsafe: ReturnType<typeof jest.fn>;
  $queryRawUnsafe: ReturnType<typeof jest.fn>;
};

function prisma(deletes: number[], failed = 0): Prisma {
  const queue = [...deletes];
  return {
    $executeRawUnsafe: jest.fn(async () => queue.shift() ?? 0),
    $queryRawUnsafe: jest.fn(async () => [{ n: failed }]),
  };
}

function service(p: Prisma, targets: RetentionTarget[], shutdown?: unknown) {
  return new RetentionService(
    p as never,
    { schema: 'inventory' },
    targets,
    shutdown as never,
  );
}

function run(s: RetentionService): Promise<{ capped: boolean }> {
  return (
    s as unknown as { runOnce(): Promise<{ capped: boolean }> }
  ).runOnce();
}

describe('RetentionService', () => {
  let warn: ReturnType<typeof jest.spyOn>;
  beforeEach(() => {
    process.env.RETENTION_BATCH_PAUSE_MS = '1';
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });
  afterEach(() => {
    for (const key of ENV_KEYS) delete process.env[key];
    jest.restoreAllMocks();
  });

  it('apaga PUBLISHED velhas em lote limitado com SKIP LOCKED, na tabela do schema', async () => {
    process.env.RETENTION_BATCH_SIZE = '10';
    const p = prisma([10, 10, 3]);
    await run(service(p, [outboxPublishedRetention()]));

    expect(p.$executeRawUnsafe).toHaveBeenCalledTimes(3);
    const [sql, retentionMs, limit] = p.$executeRawUnsafe.mock.calls[0];
    expect(sql).toContain('DELETE FROM "inventory"."MessageOutbox"');
    expect(sql).toContain('FOR UPDATE SKIP LOCKED');
    expect(sql).toContain('LIMIT $2');
    expect(sql).toContain("status = 'PUBLISHED'");
    expect(sql).not.toContain('FAILED');
    expect(sql).not.toContain('PENDING');
    expect(retentionMs).toBe(30 * 86_400_000);
    expect(limit).toBe(10);
  });

  it('para no teto de lotes e sinaliza a recuperação', async () => {
    process.env.RETENTION_BATCH_SIZE = '5';
    process.env.RETENTION_MAX_BATCHES_PER_RUN = '2';
    const p = prisma([5, 5, 5]);
    const result = await run(service(p, [processedInboundRetention()]));

    expect(p.$executeRawUnsafe).toHaveBeenCalledTimes(2);
    expect(result.capped).toBe(true);
  });

  it('usa a janela do dedupe da env e cai no default quando inválida', async () => {
    process.env.RETENTION_PROCESSED_INBOUND_DAYS = '3';
    expect(processedInboundRetention().retentionMs).toBe(3 * 86_400_000);
    process.env.RETENTION_PROCESSED_INBOUND_DAYS = '0';
    expect(processedInboundRetention().retentionMs).toBe(14 * 86_400_000);
    process.env.RETENTION_PROCESSED_INBOUND_DAYS = '1.5';
    expect(processedInboundRetention().retentionMs).toBe(14 * 86_400_000);
    expect(warn).toHaveBeenCalled();
  });

  it('loga a contagem de FAILED sem apagá-las', async () => {
    const p = prisma([0], 4);
    await run(service(p, [outboxPublishedRetention()]));

    expect(p.$queryRawUnsafe.mock.calls[0][0]).toContain("status = 'FAILED'");
    expect(
      warn.mock.calls.some((c: unknown[]) => String(c[0]).includes('4 FAILED')),
    ).toBe(true);
  });

  it('erro num alvo não impede os outros', async () => {
    const p = prisma([]);
    p.$executeRawUnsafe
      .mockImplementationOnce(async () => {
        throw new Error('db down');
      })
      .mockImplementationOnce(async () => 2);
    await run(
      service(p, [outboxPublishedRetention(), processedInboundRetention()]),
    );
    expect(p.$executeRawUnsafe).toHaveBeenCalledTimes(2);
    expect(p.$executeRawUnsafe.mock.calls[1][0]).toContain(
      '"inventory"."ProcessedInboundEvent"',
    );
  });

  it('desligado por env não agenda nada nem apaga', async () => {
    process.env.RETENTION_ENABLED = 'false';
    process.env.RETENTION_INITIAL_DELAY_MS = '1';
    const p = prisma([5]);
    const s = service(p, [outboxPublishedRetention()]);
    s.onApplicationBootstrap();
    await new Promise((r) => setTimeout(r, 30));
    expect(p.$executeRawUnsafe).not.toHaveBeenCalled();
    s.onModuleDestroy();
  });

  it('ligado executa depois do atraso inicial e drena no shutdown', async () => {
    process.env.RETENTION_INITIAL_DELAY_MS = '1';
    const drains: Array<(deadline: number) => Promise<void>> = [];
    const coordinator = {
      register: (_: string, fn: (deadline: number) => Promise<void>) =>
        drains.push(fn),
    };
    const p = prisma([0]);
    const s = service(p, [outboxPublishedRetention()], coordinator);
    s.onApplicationBootstrap();
    await new Promise((r) => setTimeout(r, 30));
    expect(p.$executeRawUnsafe).toHaveBeenCalledTimes(1);

    await drains[0](Date.now() + 100);
    await new Promise((r) => setTimeout(r, 30));
    expect(p.$executeRawUnsafe).toHaveBeenCalledTimes(1);
  });

  it('reagenda mesmo quando a execução falha de forma inesperada', async () => {
    process.env.RETENTION_INITIAL_DELAY_MS = '1';
    process.env.RETENTION_POLL_MS = '5';
    const p = prisma([]);
    const broken: RetentionTarget = {
      ...outboxPublishedRetention(),
      reportFailed: false,
      condition: () => {
        throw new Error('bad target');
      },
    };
    const s = service(p, [broken, processedInboundRetention()]);
    s.onApplicationBootstrap();
    await new Promise((r) => setTimeout(r, 60));
    s.onModuleDestroy();
    expect(p.$executeRawUnsafe.mock.calls.length).toBeGreaterThan(1);
  });

  it('sem coordenador, espera o lote em curso antes do Prisma fechar', async () => {
    let finish!: (n: number) => void;
    const p = prisma([]);
    p.$executeRawUnsafe.mockImplementationOnce(
      () => new Promise<number>((r) => (finish = r)),
    );
    const s = service(p, [processedInboundRetention()]);
    const running = run(s);
    (s as unknown as { running: Promise<unknown> }).running = running;
    let closed = false;
    const closing = s.beforeApplicationShutdown().then(() => (closed = true));
    await new Promise((r) => setTimeout(r, 20));
    expect(closed).toBe(false);
    finish(0);
    await closing;
    expect(closed).toBe(true);
  });

  it('atraso acima do limite do setTimeout cai no default', () => {
    process.env.RETENTION_POLL_MS = '2592000000';
    const s = service(prisma([]), []);
    expect((s as unknown as { pollMs: number }).pollMs).toBe(3_600_000);
  });

  it('recusa schema com caracteres inválidos', () => {
    expect(
      () => new RetentionService({} as never, { schema: 'x";drop' }, []),
    ).toThrow();
  });
});
