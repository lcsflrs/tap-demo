import { Logger } from '@nestjs/common';

const DEFAULT_TTL_HOURS = 24;
const logger = new Logger('FichaTtl');

/** Validade da ficha (ADR-016): `FICHA_TTL_HOURS`, padrão 24 h. */
export function fichaTtlMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.FICHA_TTL_HOURS;
  if (raw === undefined || raw === '') return DEFAULT_TTL_HOURS * 3_600_000;
  const hours = Number(raw);
  if (!Number.isFinite(hours) || hours <= 0) {
    logger.warn(
      `FICHA_TTL_HOURS="${raw}" inválido; usando ${DEFAULT_TTL_HOURS}`,
    );
    return DEFAULT_TTL_HOURS * 3_600_000;
  }
  return hours * 3_600_000;
}
