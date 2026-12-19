import { describe, expect, it } from 'bun:test';
import {
  INVALID_PAYMENT_METHOD,
  STALE_PAYMENT_REQUEST,
  resolvePaymentRoute,
} from './payment-route';

const NOW = new Date('2026-12-19T12:00:00Z');
const MAX = 8 * 60 * 1000;
const FRESH = new Date(NOW.getTime() - 1000).toISOString();

const route = (
  details: Record<string, unknown> | undefined,
  installments = 1,
) => resolvePaymentRoute(details, installments, NOW, MAX);

describe('resolvePaymentRoute (ADR-017)', () => {
  it('sem método segue o gateway, sem olhar a idade', () => {
    expect(route(undefined)).toEqual({ kind: 'GATEWAY' });
    expect(route({ customerId: 7, createdAt: 'lixo' })).toEqual({
      kind: 'GATEWAY',
    });
  });

  it('saldo e cartão válidos', () => {
    expect(
      route({ customerId: 7, paymentMethod: 'BALANCE', createdAt: FRESH }),
    ).toEqual({ kind: 'BALANCE', customerId: 7 });
    expect(
      route(
        {
          customerId: 7,
          paymentMethod: 'CARD',
          cardId: 'card-1',
          createdAt: FRESH,
        },
        3,
      ),
    ).toEqual({ kind: 'CARD', customerId: 7, cardId: 'card-1' });
  });

  it('método malformado vira recusa, não exceção', () => {
    const bad = [
      { customerId: 7, paymentMethod: 'PIX', createdAt: FRESH },
      { customerId: 7, paymentMethod: 'CARD', createdAt: FRESH },
      { customerId: 7, paymentMethod: 'CARD', cardId: 'a b', createdAt: FRESH },
      {
        customerId: 7,
        paymentMethod: 'BALANCE',
        cardId: 'c',
        createdAt: FRESH,
      },
      { customerId: '7', paymentMethod: 'BALANCE', createdAt: FRESH },
      { paymentMethod: 'BALANCE', createdAt: FRESH },
    ];
    for (const details of bad) {
      expect(route(details)).toEqual({
        kind: 'REJECT',
        reason: INVALID_PAYMENT_METHOD,
      });
    }
    expect(
      route({ customerId: 7, paymentMethod: 'BALANCE', createdAt: FRESH }, 2),
    ).toEqual({ kind: 'REJECT', reason: INVALID_PAYMENT_METHOD });
  });

  it('comando velho, sem data ou com data inválida é recusado', () => {
    const old = new Date(NOW.getTime() - MAX - 1).toISOString();
    for (const createdAt of [old, undefined, 'lixo', 123]) {
      expect(
        route({ customerId: 7, paymentMethod: 'BALANCE', createdAt }),
      ).toEqual({ kind: 'REJECT', reason: STALE_PAYMENT_REQUEST });
    }
    const edge = new Date(NOW.getTime() - MAX).toISOString();
    expect(
      route({ customerId: 7, paymentMethod: 'BALANCE', createdAt: edge }).kind,
    ).toBe('BALANCE');
  });
});
