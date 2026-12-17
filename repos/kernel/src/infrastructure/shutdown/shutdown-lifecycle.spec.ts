import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test';
import {
  Injectable,
  Logger,
  Module,
  OnApplicationShutdown,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { RabbitmqService } from '../rabbitmq/rabbitmq.service';
import { ShutdownCoordinator } from './shutdown-coordinator';

/**
 * Prova a ordem real do ciclo de vida do Nest: timers param em
 * onModuleDestroy, o coordenador para o consumo e drena antes de fechar, e
 * os recursos fecham em onApplicationShutdown.
 */
const calls: string[] = [];

@Injectable()
class FakeRabbit implements OnApplicationShutdown {
  async stopConsuming(): Promise<void> {
    calls.push('stopConsuming');
  }
  async onApplicationShutdown(): Promise<void> {
    calls.push('closeBroker');
  }
}

@Injectable()
class FakeOutbox implements OnModuleInit {
  constructor(private readonly shutdown: ShutdownCoordinator) {}
  onModuleInit(): void {
    this.shutdown.register('outbox', async () => {
      calls.push('drainOutbox');
    });
  }
}

@Injectable()
class FakeTimer implements OnModuleDestroy {
  onModuleDestroy(): void {
    calls.push('stopTimer');
  }
}

@Module({
  providers: [
    ShutdownCoordinator,
    { provide: RabbitmqService, useClass: FakeRabbit },
    FakeOutbox,
    FakeTimer,
  ],
})
class TestModule {}

describe('shutdown no ciclo de vida do Nest', () => {
  beforeEach(() => {
    calls.length = 0;
    for (const level of ['log', 'warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('close(SIGTERM) executa as fases na ordem', async () => {
    const app = await NestFactory.createApplicationContext(TestModule, {
      logger: false,
    });

    // O caminho do sinal chama close(signal); a tipagem pública não expõe.
    await (app as unknown as { close(signal: string): Promise<void> }).close(
      'SIGTERM',
    );

    expect(calls).toEqual([
      'stopTimer',
      'stopConsuming',
      'drainOutbox',
      'closeBroker',
    ]);
  });
});
