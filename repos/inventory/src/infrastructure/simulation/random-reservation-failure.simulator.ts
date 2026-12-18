import { Logger } from '@nestjs/common';
import { ReservationFailureSimulator } from 'src/application/inventory/reservation-failure-simulator';

/** Lê `INVENTORY_SIMULATE_FAILURE_RATE` (0..1). Ausente ou inválido = 0. */
export function parseFailureRate(
  raw: string | undefined,
  logger: Pick<Logger, 'warn'> = new Logger('ReservationFailureSimulator'),
): number {
  if (raw === undefined || raw.trim() === '') return 0;
  const rate = Number(raw);
  if (!Number.isFinite(rate) || rate < 0 || rate > 1) {
    logger.warn(
      `INVENTORY_SIMULATE_FAILURE_RATE=${raw} inválido (esperado 0..1); usando 0`,
    );
    return 0;
  }
  return rate;
}

export class RandomReservationFailureSimulator extends ReservationFailureSimulator {
  constructor(
    private readonly rate: number,
    private readonly random: () => number = Math.random,
  ) {
    super();
  }

  shouldFail(): boolean {
    return this.rate > 0 && this.random() < this.rate;
  }
}
