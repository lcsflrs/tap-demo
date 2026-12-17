import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { KernelPrismaClient } from '../prisma/prisma-delegates';
import { OutboxStatusValues } from '../prisma/prisma-delegates';
import { KERNEL_PRISMA_CLIENT } from '../prisma/prisma.tokens';

export const OUTBOX_STALE_PENDING_MS = Symbol('OUTBOX_STALE_PENDING_MS');
export const OUTBOX_HEALTH_CLOCK = Symbol('OUTBOX_HEALTH_CLOCK');

export type OutboxHealthSnapshot = {
  /**
   * Linhas que esgotaram OUTBOX_MAX_ATTEMPTS ou ficaram sem fila além de
   * OUTBOX_UNROUTABLE_MAX_AGE_MS: só saem por replay manual.
   */
  failed: number | null;
  /**
   * PENDING criadas, ou CLAIMED reservadas, há mais que OUTBOX_STALE_PENDING_MS:
   * worker parado, broker fora ou claim órfão sem reaper.
   */
  stalePending: number | null;
};

/**
 * Contagens da outbox para o health check de cada serviço. `null` quando a
 * consulta falha, para o health não cair junto com o banco.
 */
@Injectable()
export class OutboxHealth {
  private readonly logger = new Logger(OutboxHealth.name);
  private readonly staleMs: number;

  constructor(
    @Inject(KERNEL_PRISMA_CLIENT)
    private readonly prisma: KernelPrismaClient,
    @Optional()
    @Inject(OUTBOX_STALE_PENDING_MS)
    staleMs?: number,
    @Optional()
    @Inject(OUTBOX_HEALTH_CLOCK)
    private readonly now: () => Date = () => new Date(),
  ) {
    this.staleMs =
      staleMs ?? parsePositiveInt(process.env.OUTBOX_STALE_PENDING_MS, 60_000);
  }

  async snapshot(): Promise<OutboxHealthSnapshot> {
    const cutoff = new Date(this.now().getTime() - this.staleMs);
    try {
      const [failed, stalePending] = await Promise.all([
        this.prisma.messageOutbox.count({
          where: { status: OutboxStatusValues.FAILED },
        }),
        this.prisma.messageOutbox.count({
          where: {
            OR: [
              { status: OutboxStatusValues.PENDING, createdAt: { lt: cutoff } },
              { status: OutboxStatusValues.CLAIMED, claimedAt: { lt: cutoff } },
            ],
          },
        }),
      ]);
      return { failed, stalePending };
    } catch (err) {
      this.logger.warn(
        `Outbox health query failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { failed: null, stalePending: null };
    }
  }
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}
