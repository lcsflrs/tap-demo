/**
 * Segredo do JWT emitido pelo auth, com a política do ADR-012: valor de dev
 * só com NODE_ENV development/test; fora disso, ausente, de exemplo ou curto
 * falha o boot. Cópia da do gateway (ADR-013): JWT não é scaffolding do
 * kernel, e o gateway não pode depender dele (ADR-006).
 */
import { Logger } from '@nestjs/common';

export const EXAMPLE_JWT_SECRET = 'dev-auth-jwt-secret-change-me';
const MIN_SECRET_LENGTH = 32;

export function isDevEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === 'development' || env.NODE_ENV === 'test';
}

export function resolveJwtSecret(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.AUTH_JWT_SECRET?.trim();
  const missing = !raw || raw === EXAMPLE_JWT_SECRET;
  if (isDevEnv(env)) {
    if (missing) {
      new Logger('RealtimeConfig').warn(
        'AUTH_JWT_SECRET ausente ou de exemplo: usando o valor de dev',
      );
      return EXAMPLE_JWT_SECRET;
    }
    return raw;
  }
  const label = env.NODE_ENV ? `NODE_ENV=${env.NODE_ENV}` : 'NODE_ENV ausente';
  if (missing) {
    throw new Error(
      `AUTH_JWT_SECRET é obrigatório fora de development/test (${label}) e não pode ser o valor de exemplo`,
    );
  }
  if (raw.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `AUTH_JWT_SECRET precisa de pelo menos ${MIN_SECRET_LENGTH} caracteres fora de development/test`,
    );
  }
  return raw;
}
