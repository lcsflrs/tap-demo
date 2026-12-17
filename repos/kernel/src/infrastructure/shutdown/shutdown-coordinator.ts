import { BeforeApplicationShutdown, Injectable, Logger } from '@nestjs/common';
import { RabbitmqService } from '../rabbitmq/rabbitmq.service';

/** Recebe o instante (epoch ms) até o qual a fase pode durar. */
export type ShutdownDrainer = (deadline: number) => Promise<void>;

const DEFAULT_SHUTDOWN_TIMEOUT_MS = 25_000;
/** Maior atraso que o setTimeout aceita; acima disso ele dispara em 1 ms. */
const MAX_TIMER_MS = 2_147_483_647;

/** Prazo total do shutdown, do primeiro sinal até o processo sair. */
export function shutdownTimeoutMs(): number {
  const n = Number(process.env.SHUTDOWN_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 && n <= MAX_TIMER_MS
    ? n
    : DEFAULT_SHUTDOWN_TIMEOUT_MS;
}

/**
 * Conduz a parte ordenada do shutdown em `beforeApplicationShutdown`, que o
 * Nest chama depois dos `onModuleDestroy` e antes de fechar HTTP e gRPC:
 * para o consumo, espera os handlers em voo e roda os drenadores (outbox).
 * Canais, conexão e Prisma fecham depois, em `onApplicationShutdown`.
 * A ordem não depende da distância entre módulos.
 */
@Injectable()
export class ShutdownCoordinator implements BeforeApplicationShutdown {
  private readonly logger = new Logger(ShutdownCoordinator.name);
  private readonly drainers: { name: string; drain: ShutdownDrainer }[] = [];
  private deadline?: number;
  private running?: Promise<void>;

  constructor(private readonly rabbitmq: RabbitmqService) {}

  register(name: string, drain: ShutdownDrainer): void {
    this.drainers.push({ name, drain });
  }

  isDraining(): boolean {
    return this.deadline !== undefined;
  }

  /**
   * Marca o início do shutdown (o health passa a responder `draining`) e
   * fixa o prazo das fases. Chamado no primeiro sinal, antes dos hooks.
   */
  begin(signal?: string): number {
    if (this.deadline === undefined) {
      const total = shutdownTimeoutMs();
      // Parte do prazo fica para fechar HTTP, gRPC, broker e banco.
      const reserve = Math.min(5_000, Math.floor(total / 5));
      this.deadline = Date.now() + total - reserve;
      this.logger.log(
        `Shutdown started${signal ? ` (${signal})` : ''}: draining`,
      );
    }
    return this.deadline;
  }

  beforeApplicationShutdown(signal?: string): Promise<void> {
    this.running ??= this.drain(signal);
    return this.running;
  }

  private async drain(signal?: string): Promise<void> {
    const deadline = this.begin(signal);
    const started = Date.now();
    this.logger.log('Shutdown phase: stop consuming');
    await this.rabbitmq.stopConsuming(deadline);
    for (const { name, drain } of this.drainers) {
      this.logger.log(`Shutdown phase: drain ${name}`);
      try {
        await drain(deadline);
      } catch (err) {
        this.logger.error(
          `Shutdown drain "${name}" failed`,
          err instanceof Error ? err.stack : String(err),
        );
      }
    }
    this.logger.log(
      `Shutdown drained in ${Date.now() - started}ms; closing servers and connections`,
    );
  }
}
