/**
 * Política de valores de dev do auth (ADR-012): `NODE_ENV` igual a
 * `development` ou `test` é o único guarda-corpo. Qualquer outro valor,
 * inclusive ausente ou `staging`, exige configuração real e falha o boot.
 */
import { Logger } from "@nestjs/common";

const DEV_ENVS = new Set(["development", "test"]);
const MIN_SECRET_LENGTH = 32;
const logger = new Logger("AuthConfig");

export function isDevEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return DEV_ENVS.has(env.NODE_ENV ?? "");
}

function envLabel(env: NodeJS.ProcessEnv): string {
  return env.NODE_ENV ? `NODE_ENV=${env.NODE_ENV}` : "NODE_ENV ausente";
}

/**
 * Lê um segredo obrigatório. Ausente ou igual ao valor de exemplo só passa em
 * dev/test (com aviso); fora de dev também exige tamanho mínimo.
 */
export function resolveSecret(
  name: string,
  exampleValue: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const raw = env[name]?.trim();
  const missing = !raw || raw === exampleValue;
  if (isDevEnv(env)) {
    if (missing) {
      logger.warn(`${name} ausente ou de exemplo: usando o valor de dev`);
      return exampleValue;
    }
    return raw;
  }
  if (missing) {
    throw new Error(
      `${name} é obrigatório fora de development/test (${envLabel(env)}) e não pode ser o valor de exemplo`,
    );
  }
  if (raw.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `${name} precisa de pelo menos ${MIN_SECRET_LENGTH} caracteres fora de development/test`,
    );
  }
  return raw;
}

/**
 * Código OTP fixo (`AUTH_OTP_FIXED_CODE`, 6 dígitos), só em dev/test. Definido
 * em outro ambiente falha o boot em vez de ser ignorado em silêncio.
 */
export function resolveFixedOtpCode(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const raw = env.AUTH_OTP_FIXED_CODE?.trim();
  if (!raw) return null;
  if (!isDevEnv(env)) {
    throw new Error(
      `AUTH_OTP_FIXED_CODE só é permitido em development/test (${envLabel(env)})`,
    );
  }
  if (!/^\d{6}$/.test(raw)) {
    throw new Error("AUTH_OTP_FIXED_CODE precisa ter 6 dígitos");
  }
  return raw;
}
