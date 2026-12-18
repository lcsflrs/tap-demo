import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test';
import { Logger, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext } from '@nestjs/common';
import { enableGracefulShutdown } from './graceful-shutdown';

describe('enableGracefulShutdown', () => {
  let before: Record<string, unknown[]>;

  beforeEach(() => {
    before = {
      SIGTERM: process.listeners('SIGTERM'),
      SIGINT: process.listeners('SIGINT'),
    };
    for (const level of ['log', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
    process.env.SHUTDOWN_TIMEOUT_MS = '20';
  });

  afterEach(() => {
    for (const signal of ['SIGTERM', 'SIGINT'] as const) {
      for (const listener of process.listeners(signal)) {
        if (!before[signal].includes(listener)) {
          process.removeListener(signal, listener as () => void);
        }
      }
    }
    delete process.env.SHUTDOWN_TIMEOUT_MS;
    jest.restoreAllMocks();
  });

  function app(get: () => unknown) {
    return {
      enableShutdownHooks: jest.fn(),
      get: jest.fn(get),
    };
  }

  it('liga os hooks com useProcessExit e, no sinal, marca draining e arma a saída forçada', async () => {
    const exit = jest
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);
    const coordinator = { begin: jest.fn() };
    const nest = app(() => coordinator);

    enableGracefulShutdown(nest as unknown as INestApplicationContext);
    expect(nest.enableShutdownHooks).toHaveBeenCalledWith(
      ['SIGTERM', 'SIGINT'],
      { useProcessExit: true },
    );

    process.emit('SIGTERM', 'SIGTERM');
    process.emit('SIGINT', 'SIGINT');
    expect(coordinator.begin).toHaveBeenCalledTimes(1);
    expect(coordinator.begin).toHaveBeenCalledWith('SIGTERM');

    await new Promise((r) => setTimeout(r, 60));
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('sem coordenador (auth) só liga os hooks e o prazo', async () => {
    const exit = jest
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);
    const nest = app(() => {
      throw new Error('not found');
    });

    enableGracefulShutdown(nest as unknown as INestApplicationContext, {
      coordinator: false,
    });
    expect(nest.get).not.toHaveBeenCalled();
    process.emit('SIGTERM', 'SIGTERM');

    await new Promise((r) => setTimeout(r, 60));
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('app Nest real sem RabbitmqModule (auth) sobe com coordinator: false', async () => {
    const exit = jest
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);
    @Module({})
    class EmptyModule {}
    const raw = await NestFactory.createApplicationContext(EmptyModule, {
      logger: false,
    });
    jest.spyOn(raw, 'enableShutdownHooks').mockImplementation(() => raw);
    // O NestFactory.create devolve o app atrás deste proxy, que roda cada
    // método no ExceptionsZone: um app.get que lança vira process.exit(1).
    const app = (
      NestFactory as unknown as {
        createNestInstance(a: INestApplicationContext): INestApplicationContext;
      }
    ).createNestInstance(raw);

    enableGracefulShutdown(app, { coordinator: false });

    expect(exit).not.toHaveBeenCalled();
    await raw.close();
  });

  it('sem sinal não arma a saída forçada', async () => {
    const exit = jest
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);

    enableGracefulShutdown(
      app(() => ({ begin: jest.fn() })) as unknown as INestApplicationContext,
    );

    await new Promise((r) => setTimeout(r, 60));
    expect(exit).not.toHaveBeenCalled();
  });
});
