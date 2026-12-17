import { describe, expect, it } from 'bun:test';
import { Id } from '@tap/kernel/domain';
import {
  deterministicPaymentId,
  paymentIdempotencyKey,
} from './payment-identity';

describe('payment identity', () => {
  it('deriva a chave do pedido', () => {
    expect(paymentIdempotencyKey(new Id('order-1'))).toBe(
      'order-payment:order-1',
    );
  });

  it('gera o mesmo UUID v5 para a mesma chave e outro para outra chave', () => {
    const a = deterministicPaymentId('order-payment:order-1').toJSON();
    expect(deterministicPaymentId('order-payment:order-1').toJSON()).toBe(a);
    expect(deterministicPaymentId('order-payment:order-2').toJSON()).not.toBe(
      a,
    );
    expect(a).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });
});
