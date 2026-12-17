import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import {
  OrderConcurrencyError,
  OrderRepository,
} from 'src/domain/repositories/order.repository';
import { TimeoutOrderSagaCommand } from '../commands/timeout-order-saga.handler';

export const SAGA_WATCHDOG_CONFIG = Symbol('SAGA_WATCHDOG_CONFIG');
export const SAGA_WATCHDOG_CLOCK = Symbol('SAGA_WATCHDOG_CLOCK');

/** Soma dos atrasos da política `default` de retry dos consumers (kernel). */
const CONSUMER_RETRY_WINDOW_MS = 5_000 + 30_000 + 300_000;

export type SagaWatchdogConfig = {
  enabled: boolean;
  pollMs: number;
  /**
   * Quanto tempo um passo da saga pode ficar sem resposta. O default (10 min)
   * fica acima da janela de retry dos consumers (5 s + 30 s + 300 s).
   */
  timeoutMs: number;
  batchSize: number;
  maxReemits: number;
  shutdownDrainMs: number;
};

export function readSagaWatchdogConfig(
  env: Record<string, string | undefined>,
): SagaWatchdogConfig {
  return {
    enabled: (env.SAGA_WATCHDOG_ENABLED ?? 'true').toLowerCase() !== 'false',
    pollMs: positiveInt(env.SAGA_WATCHDOG_POLL_MS, 30_000),
    timeoutMs: positiveInt(env.SAGA_TIMEOUT_MS, 600_000),
    batchSize: positiveInt(env.SAGA_WATCHDOG_BATCH_SIZE, 50),
    maxReemits: nonNegativeInt(env.SAGA_TIMEOUT_MAX_REEMITS, 3),
    shutdownDrainMs: positiveInt(env.SAGA_WATCHDOG_SHUTDOWN_DRAIN_MS, 5_000),
  };
}

/**
 * Varre pedidos cujo passo da saga passou do limite e despacha
 * `TimeoutOrderSagaCommand` para cada um. Mesmo shape do
 * `OutboxWorkerService`: `setInterval`, uma varredura por vez, drain no
 * shutdown.
 *
 * Várias réplicas podem varrer o mesmo pedido. Não há claim: o agregado ignora
 * timeout em estado que já mudou, e o `update` com versão otimista rejeita a
 * escrita concorrente (`OrderConcurrencyError`, tratado aqui como benigno).
 */
@Injectable()
export class SagaWatchdogService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(SagaWatchdogService.name);
  private interval: ReturnType<typeof setInterval> | undefined;
  private sweeping = false;
  private stopping = false;

  constructor(
    private readonly orderRepository: OrderRepository,
    private readonly commandBus: CommandBus,
    @Inject(SAGA_WATCHDOG_CONFIG)
    private readonly config: SagaWatchdogConfig,
    @Optional()
    @Inject(SAGA_WATCHDOG_CLOCK)
    private readonly now: () => Date = () => new Date(),
  ) {}

  onApplicationBootstrap() {
    if (!this.config.enabled) {
      this.logger.log('Saga watchdog disabled (SAGA_WATCHDOG_ENABLED=false)');
      return;
    }
    this.logger.log(
      `Saga watchdog every ${this.config.pollMs}ms, timeout ${this.config.timeoutMs}ms`,
    );
    if (this.config.timeoutMs <= CONSUMER_RETRY_WINDOW_MS) {
      this.logger.warn(
        `SAGA_TIMEOUT_MS=${this.config.timeoutMs} is within the consumer retry window (${CONSUMER_RETRY_WINDOW_MS}ms): results still in retry may be timed out`,
      );
    }
    this.interval = setInterval(() => {
      void this.sweep();
    }, this.config.pollMs);
  }

  async onModuleDestroy() {
    this.stopping = true;
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = undefined;
    }
    const deadline = Date.now() + this.config.shutdownDrainMs;
    while (this.sweeping && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  async sweep(): Promise<void> {
    if (this.sweeping || this.stopping) return;
    this.sweeping = true;
    try {
      const cutoff = new Date(this.now().getTime() - this.config.timeoutMs);
      const candidates = await this.orderRepository.findSagaTimeoutCandidates(
        cutoff,
        this.config.batchSize,
        this.config.maxReemits,
      );
      for (const candidate of candidates) {
        if (this.stopping) break;
        await this.expire(candidate.orderId, candidate.correlationId, cutoff);
      }
    } catch (err) {
      this.logger.error(
        'Saga watchdog sweep failed',
        err instanceof Error ? err.stack : String(err),
      );
    } finally {
      this.sweeping = false;
    }
  }

  private async expire(
    orderId: string,
    correlationId: string | null,
    cutoff: Date,
  ): Promise<void> {
    try {
      await this.commandBus.execute(
        new TimeoutOrderSagaCommand(
          orderId,
          correlationId,
          cutoff,
          this.config.maxReemits,
        ),
      );
    } catch (err) {
      if (err instanceof OrderConcurrencyError) {
        this.logger.debug(
          `Order ${orderId} changed during saga timeout; next sweep re-evaluates`,
        );
        return;
      }
      this.logger.error(
        `Saga timeout failed for order ${orderId}`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }
}

function nonNegativeInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

function positiveInt(raw: string | undefined, fallback: number): number {
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}
