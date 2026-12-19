import { describe, expect, it } from 'bun:test';
import { parseCreditArgs } from './wallet-credit.args';

const DEV = { ALLOW_DEV_CREDIT: '1', NODE_ENV: 'development' };

describe('wallet:credit (ADR-017)', () => {
  it('aceita cliente e centavos inteiros positivos', () => {
    expect(parseCreditArgs(['6', '5000'], DEV)).toEqual({
      customerId: 6,
      amountInCents: 5000,
    });
  });

  it('exige ALLOW_DEV_CREDIT=1 e recusa production', () => {
    expect(() => parseCreditArgs(['6', '5000'], {})).toThrow(
      'só de desenvolvimento',
    );
    expect(() =>
      parseCreditArgs(['6', '5000'], { ...DEV, NODE_ENV: 'production' }),
    ).toThrow('só de desenvolvimento');
  });

  it('recusa argumentos ausentes, negativos, fracionários ou zero', () => {
    for (const argv of [
      [],
      ['6'],
      ['6', '-1'],
      ['6', '1.5'],
      ['0', '10'],
      ['6', '0'],
      ['x', '1'],
    ]) {
      expect(() => parseCreditArgs(argv, DEV)).toThrow('uso:');
    }
  });
});
