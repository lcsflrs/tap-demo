import { describe, expect, it } from 'bun:test';
import { DEFAULT_PAYMENT_MAX_REQUEST_AGE_MS } from 'src/domain/model/payment-route';
import { paymentMaxRequestAgeMs } from './payment-config';

describe('paymentMaxRequestAgeMs (ADR-017)', () => {
  it('vem do ambiente, com padrão de 5 min', () => {
    expect(DEFAULT_PAYMENT_MAX_REQUEST_AGE_MS).toBe(300_000);
    expect(paymentMaxRequestAgeMs(undefined)).toBe(300_000);
    expect(paymentMaxRequestAgeMs('60000')).toBe(60000);
    expect(paymentMaxRequestAgeMs('-1')).toBe(300_000);
  });
});
