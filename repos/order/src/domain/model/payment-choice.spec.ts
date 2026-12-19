import { describe, expect, it } from 'bun:test';
import { PaymentChoice, PaymentMethod } from './payment-choice';

describe('PaymentChoice (ADR-017)', () => {
  it('saldo sem cartão', () => {
    expect(PaymentChoice.create(PaymentMethod.BALANCE, null).toJSON()).toEqual({
      paymentMethod: PaymentMethod.BALANCE,
      cardId: null,
    });
  });

  it('cartão exige cardId válido', () => {
    expect(PaymentChoice.create(PaymentMethod.CARD, 'card-1').cardId).toBe(
      'card-1',
    );
    expect(() => PaymentChoice.create(PaymentMethod.CARD, null)).toThrow();
    expect(() => PaymentChoice.create(PaymentMethod.CARD, '')).toThrow();
    expect(() => PaymentChoice.create(PaymentMethod.CARD, 'a b')).toThrow();
    expect(() =>
      PaymentChoice.create(PaymentMethod.CARD, 'x'.repeat(65)),
    ).toThrow();
  });

  it('saldo proíbe cardId', () => {
    expect(() =>
      PaymentChoice.create(PaymentMethod.BALANCE, 'card-1'),
    ).toThrow();
  });

  it('restaura de colunas nulas como ausente', () => {
    expect(PaymentChoice.fromColumns(null, null)).toBeNull();
    expect(PaymentChoice.fromColumns('CARD', 'c1')?.method).toBe(
      PaymentMethod.CARD,
    );
  });
});
