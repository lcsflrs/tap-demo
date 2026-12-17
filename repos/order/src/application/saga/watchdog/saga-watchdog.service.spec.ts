import { afterEach, describe, expect, it, jest } from 'bun:test';
import { Logger } from '@nestjs/common';
import { OrderConcurrencyError } from 'src/domain/repositories/order.repository';
import { TimeoutOrderSagaCommand } from '../commands/timeout-order-saga.handler';
import {
  SagaWatchdogConfig,
  SagaWatchdogService,
  readSagaWatchdogConfig,
} from './saga-watchdog.service';

const CONFIG: SagaWatchdogConfig = {
  enabled: true,
  pollMs: 30_000,
  timeoutMs: 300_000,
  batchSize: 10,
  maxReemits: 3,
  shutdownDrainMs: 100,
};

function setup(
  candidates: { orderId: string; correlationId: string | null }[],
  execute: (command: TimeoutOrderSagaCommand) => Promise<unknown> = async () =>
    undefined,
) {
  const repository = {
    findSagaTimeoutCandidates: jest.fn(async () => candidates),
  };
  const commandBus = { execute: jest.fn(execute) };
  const now = new Date('2026-12-17T12:00:00Z');
  const service = new SagaWatchdogService(
    repository as never,
    commandBus as never,
    CONFIG,
    () => now,
  );
  return { service, repository, commandBus, now };
}

describe('SagaWatchdogService.sweep', () => {
  afterEach(() => jest.restoreAllMocks());

  it('busca candidatos anteriores ao corte e despacha um comando por pedido', async () => {
    const { service, repository, commandBus, now } = setup([
      { orderId: 'o-1', correlationId: 'c-1' },
      { orderId: 'o-2', correlationId: null },
    ]);

    await service.sweep();

    const cutoff = new Date(now.getTime() - CONFIG.timeoutMs);
    expect(repository.findSagaTimeoutCandidates).toHaveBeenCalledWith(
      cutoff,
      CONFIG.batchSize,
      CONFIG.maxReemits,
    );
    expect(commandBus.execute.mock.calls.map((c) => c[0])).toEqual([
      new TimeoutOrderSagaCommand('o-1', 'c-1', cutoff, 3),
      new TimeoutOrderSagaCommand('o-2', null, cutoff, 3),
    ]);
  });

  it('sem candidatos, não despacha nada', async () => {
    const { service, commandBus } = setup([]);

    await service.sweep();

    expect(commandBus.execute).not.toHaveBeenCalled();
  });

  it('segue para o próximo pedido quando um falha por concorrência ou erro', async () => {
    const { service, commandBus } = setup(
      [
        { orderId: 'o-1', correlationId: 'c-1' },
        { orderId: 'o-2', correlationId: 'c-2' },
        { orderId: 'o-3', correlationId: 'c-3' },
      ],
      async (command) => {
        if (command.orderId === 'o-1')
          throw new OrderConcurrencyError('o-1', 1);
        if (command.orderId === 'o-2') throw new Error('db down');
        return undefined;
      },
    );

    await service.sweep();

    expect(commandBus.execute).toHaveBeenCalledTimes(3);
  });

  it('não varre de novo enquanto uma varredura está em andamento', async () => {
    let release: () => void = () => {};
    const blocked = new Promise<void>((resolve) => (release = resolve));
    const { service, repository } = setup(
      [{ orderId: 'o-1', correlationId: 'c-1' }],
      () => blocked,
    );

    const first = service.sweep();
    await service.sweep();
    release();
    await first;

    expect(repository.findSagaTimeoutCandidates).toHaveBeenCalledTimes(1);
  });
});

describe('SagaWatchdogService.onApplicationBootstrap', () => {
  afterEach(() => jest.restoreAllMocks());

  function boot(timeoutMs: number) {
    const service = new SagaWatchdogService(
      { findSagaTimeoutCandidates: jest.fn(async () => []) } as never,
      { execute: jest.fn() } as never,
      { ...CONFIG, timeoutMs, pollMs: 60_000 },
    );
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    service.onApplicationBootstrap();
    return { service, warn };
  }

  it('avisa quando o timeout não passa da janela de retry dos consumers', async () => {
    const { service, warn } = boot(120_000);
    await service.onModuleDestroy();

    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('não avisa com o default', async () => {
    const { service, warn } = boot(600_000);
    await service.onModuleDestroy();

    expect(warn).not.toHaveBeenCalled();
  });
});

describe('readSagaWatchdogConfig', () => {
  it('usa defaults conservadores', () => {
    expect(readSagaWatchdogConfig({})).toEqual({
      enabled: true,
      pollMs: 30_000,
      timeoutMs: 600_000,
      batchSize: 50,
      maxReemits: 3,
      shutdownDrainMs: 5_000,
    });
  });

  it('aceita 0 reemissões: escala ou falha no primeiro timeout', () => {
    expect(
      readSagaWatchdogConfig({ SAGA_TIMEOUT_MAX_REEMITS: '0' }).maxReemits,
    ).toBe(0);
    expect(
      readSagaWatchdogConfig({ SAGA_TIMEOUT_MAX_REEMITS: '-1' }).maxReemits,
    ).toBe(3);
  });

  it('lê as variáveis de ambiente e ignora valores inválidos', () => {
    expect(
      readSagaWatchdogConfig({
        SAGA_WATCHDOG_ENABLED: 'false',
        SAGA_WATCHDOG_POLL_MS: '1000',
        SAGA_TIMEOUT_MS: 'abc',
        SAGA_WATCHDOG_BATCH_SIZE: '0',
        SAGA_TIMEOUT_MAX_REEMITS: '5',
      }),
    ).toMatchObject({
      enabled: false,
      pollMs: 1000,
      timeoutMs: 600_000,
      batchSize: 50,
      maxReemits: 5,
    });
  });
});
