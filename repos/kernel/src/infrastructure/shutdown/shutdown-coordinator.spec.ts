import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test';
import { Logger } from '@nestjs/common';
import type { RabbitmqService } from '../rabbitmq/rabbitmq.service';
import { ShutdownCoordinator } from './shutdown-coordinator';

describe('ShutdownCoordinator', () => {
  let calls: string[];
  let rabbit: { stopConsuming: ReturnType<typeof jest.fn> };

  beforeEach(() => {
    calls = [];
    rabbit = {
      stopConsuming: jest.fn(async () => {
        calls.push('stopConsuming');
      }),
    };
    for (const level of ['log', 'warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
    delete process.env.SHUTDOWN_TIMEOUT_MS;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete process.env.SHUTDOWN_TIMEOUT_MS;
  });

  function build(): ShutdownCoordinator {
    return new ShutdownCoordinator(rabbit as unknown as RabbitmqService);
  }

  it('para o consumo antes de rodar os drenadores registrados', async () => {
    const coordinator = build();
    coordinator.register('outbox', async () => {
      calls.push('outbox');
    });

    await coordinator.beforeApplicationShutdown('SIGTERM');

    expect(calls).toEqual(['stopConsuming', 'outbox']);
  });

  it('repassa o mesmo prazo, contado do início, a todas as fases', async () => {
    process.env.SHUTDOWN_TIMEOUT_MS = '10000';
    const coordinator = build();
    let drainDeadline = 0;
    coordinator.register('outbox', async (deadline) => {
      drainDeadline = deadline;
    });
    const before = Date.now();

    await coordinator.beforeApplicationShutdown('SIGTERM');

    const stopDeadline = rabbit.stopConsuming.mock.calls[0][0] as number;
    expect(drainDeadline).toBe(stopDeadline);
    // Reserva parte do prazo para fechar HTTP, gRPC, broker e banco.
    expect(stopDeadline).toBeGreaterThanOrEqual(before + 7000);
    expect(stopDeadline).toBeLessThanOrEqual(Date.now() + 8000);
  });

  it('é idempotente: duas chamadas executam as fases uma vez', async () => {
    const coordinator = build();

    await Promise.all([
      coordinator.beforeApplicationShutdown('SIGTERM'),
      coordinator.beforeApplicationShutdown('SIGINT'),
    ]);

    expect(rabbit.stopConsuming).toHaveBeenCalledTimes(1);
  });

  it('isDraining fica verdadeiro já no begin do primeiro sinal', () => {
    const coordinator = build();
    expect(coordinator.isDraining()).toBe(false);

    coordinator.begin('SIGTERM');

    expect(coordinator.isDraining()).toBe(true);
    expect(rabbit.stopConsuming).not.toHaveBeenCalled();
  });

  it('falha de um drenador não impede os seguintes', async () => {
    const coordinator = build();
    coordinator.register('a', async () => {
      throw new Error('boom');
    });
    coordinator.register('b', async () => {
      calls.push('b');
    });

    await coordinator.beforeApplicationShutdown('SIGTERM');

    expect(calls).toEqual(['stopConsuming', 'b']);
    expect(Logger.prototype.error).toHaveBeenCalled();
  });
});
