import { AuthUserStatus } from "./auth-user-status.enum";

/**
 * Dados do cadastro que o login pede (US-33a, ADR-018). Validação igual à do
 * webclient. Nunca coloque o valor em mensagem de erro ou log (ADR-018, D2).
 */
export type PendentField = "document" | "phone";

const MAX_INPUT_LENGTH = 32;

/**
 * Só dígitos e a pontuação usual (`. - ( ) +` e espaço). Outro caractere ou
 * entrada longa demais devolve "", que nenhuma validação aceita.
 */
export function normalizeDigits(value: string): string {
  if (value.length > MAX_INPUT_LENGTH || !/^[\d.\-()+ ]*$/.test(value)) {
    return "";
  }
  return value.replace(/\D/g, "");
}

/** CPF com 11 dígitos, dígitos verificadores e sem sequência repetida. */
export function isValidCpf(cpf: string): boolean {
  if (!/^\d{11}$/.test(cpf) || /^(\d)\1{10}$/.test(cpf)) return false;
  const digits = cpf.split("").map(Number);
  const check = (length: number): number => {
    let sum = 0;
    for (let i = 0; i < length; i++) sum += digits[i] * (length + 1 - i);
    const rest = (sum * 10) % 11;
    return rest === 10 ? 0 : rest;
  };
  return check(9) === digits[9] && check(10) === digits[10];
}

/** Celular com DDD: exatamente 11 dígitos. */
export function isValidPhone(phone: string): boolean {
  return /^\d{11}$/.test(phone);
}

export function pendentFields(user: {
  document: string | null;
  phone: string | null;
}): PendentField[] {
  const missing: PendentField[] = [];
  if (!user.document) missing.push("document");
  if (!user.phone) missing.push("phone");
  return missing;
}

/**
 * O status vem dos dados, não da coluna (ADR-018, decisão 3): um `auth` velho
 * na janela de deploy pode ter gravado READY sem CPF.
 */
export function statusOf(user: {
  document: string | null;
  phone: string | null;
}): AuthUserStatus {
  return pendentFields(user).length === 0
    ? AuthUserStatus.READY
    : AuthUserStatus.PENDENT;
}
