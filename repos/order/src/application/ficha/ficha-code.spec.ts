import { describe, expect, it } from 'bun:test';
import { generateFichaCode, normalizeFichaCode } from './ficha-code';

describe('código da ficha (US-30b)', () => {
  it('gera 8 caracteres do alfabeto Crockford, sem I, L, O nem U', () => {
    for (let i = 0; i < 500; i += 1) {
      expect(generateFichaCode()).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/);
    }
  });

  it('normaliza o que o operador digita', () => {
    expect(normalizeFichaCode(' abcd-2345 ')).toBe('ABCD2345');
    expect(normalizeFichaCode('oIlo 1234')).toBe('01101234');
  });

  it('recusa tamanho errado ou caractere fora do alfabeto', () => {
    expect(normalizeFichaCode('ABC')).toBeNull();
    expect(normalizeFichaCode('ABCD23456')).toBeNull();
    expect(normalizeFichaCode('ABCD234U')).toBeNull();
    expect(normalizeFichaCode('ABCD234!')).toBeNull();
    expect(normalizeFichaCode('')).toBeNull();
  });
});
