const CROCKFORD = /^[0-9A-HJKMNP-TV-Z]{8}$/;

/**
 * Espelho do `normalizeFichaCode` do order (ADR-016): maiúsculas, sem espaços
 * nem hífens, `O` vale `0` e `I`/`L` valem `1`. `null` se não for um código.
 */
export function normalizeFichaCode(raw: string): string | null {
  const code = raw
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
  return CROCKFORD.test(code) ? code : null;
}

/** `ABCD2345` → `ABCD-2345`, para ler em voz alta e digitar. */
export function formatFichaCode(code: string): string {
  return code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}
