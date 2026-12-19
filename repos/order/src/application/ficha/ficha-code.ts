import { randomBytes } from 'node:crypto';

/** Crockford base32: sem I, L, O nem U, para não confundir ao digitar. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_LENGTH = 8;
const VALID = new RegExp(`^[${ALPHABET}]{${CODE_LENGTH}}$`);

/** Código da ficha (ADR-016): 8 caracteres, 40 bits aleatórios. */
export function generateFichaCode(): string {
  const bytes = randomBytes(CODE_LENGTH);
  let code = '';
  for (const byte of bytes) code += ALPHABET[byte % ALPHABET.length];
  return code;
}

/**
 * Código como o operador digita ou o QR entrega: maiúsculas, sem hífen nem
 * espaço, `O`→`0` e `I`/`L`→`1` (Crockford). `null` quando não é um código
 * válido, para recusar antes de ir ao banco.
 */
export function normalizeFichaCode(raw: string): string | null {
  const code = raw
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  return VALID.test(code) ? code : null;
}
