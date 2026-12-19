import { Logger } from "@nestjs/common";

const DEFAULT_OPERATOR_TTL_SECONDS = 12 * 60 * 60;
const logger = new Logger("OperatorAccess");

/**
 * Permissão interina de operador do balcão (ADR-016): e-mails da lista
 * `OPERATOR_EMAILS`, separados por vírgula, sem diferenciar caixa. Lista
 * ausente ou vazia: ninguém é operador. Sai quando o roster do partner
 * (P-04/P-05) autorizar a leitura.
 */
export function isOperatorEmail(
  email: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const target = email.trim().toLowerCase();
  if (!target) return false;
  return (env.OPERATOR_EMAILS ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .some((entry) => entry !== "" && entry === target);
}

/** Validade do token de operador: um turno (12 h) por padrão. */
export function operatorJwtTtlSeconds(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.OPERATOR_JWT_TTL_SECONDS;
  if (raw === undefined || raw === "") return DEFAULT_OPERATOR_TTL_SECONDS;
  const value = Number(raw);
  if (Number.isInteger(value) && value > 0) return value;
  logger.warn(
    `OPERATOR_JWT_TTL_SECONDS="${raw}" inválido; usando ${DEFAULT_OPERATOR_TTL_SECONDS}`,
  );
  return DEFAULT_OPERATOR_TTL_SECONDS;
}
