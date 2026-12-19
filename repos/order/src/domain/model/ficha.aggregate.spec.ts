import { describe, expect, it } from 'bun:test';
import { Cents, Id } from '@tap/kernel/domain';
import {
  Ficha,
  FichaAlreadyRedeemedError,
  FichaExpiredError,
  FichaWrongShopError,
} from './ficha.aggregate';
import { FichaStatus } from './ficha-status.enum';
import { PaymentChoice, PaymentMethod } from './payment-choice';

const NOW = new Date('2026-12-19T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

function newFicha(overrides: Partial<Parameters<typeof Ficha.create>[0]> = {}) {
  return Ficha.create({
    id: new Id('f-1'),
    code: 'ABCD2345',
    customerId: new Id('7'),
    shopId: new Id('1'),
    installments: 1,
    items: [
      {
        productId: new Id('brahma'),
        productName: 'Brahma',
        quantity: 2,
        unitPrice: Cents.create(550),
      },
      {
        productId: new Id('gelo'),
        productName: 'Gelo',
        quantity: 1,
        unitPrice: Cents.create(110),
      },
    ],
    now: NOW,
    ttlMs: DAY,
    ...overrides,
  });
}

describe('Ficha (US-30b, ADR-016)', () => {
  it('congela itens e preço, soma o total e vale até now + ttl', () => {
    const ficha = newFicha();
    const json = ficha.toJSON();
    expect(json.totalInCents).toBe(1210);
    expect(json.expiresAt).toEqual(new Date(NOW.getTime() + DAY));
    expect(json.items).toHaveLength(2);
    expect(ficha.statusAt(NOW)).toBe(FichaStatus.AWAITING_REDEEM);
  });

  it('não emite evento de domínio na criação', () => {
    expect(newFicha().getUncommittedEvents()).toEqual([]);
  });

  it('recusa ficha sem itens, quantidade inválida e preço inválido', () => {
    expect(() => newFicha({ items: [] })).toThrow('at least one item');
    expect(() =>
      newFicha({
        items: [
          {
            productId: new Id('p'),
            productName: 'P',
            quantity: 0,
            unitPrice: Cents.create(100),
          },
        ],
      }),
    ).toThrow('quantity');
    expect(() =>
      newFicha({
        items: [
          {
            productId: new Id('p'),
            productName: 'P',
            quantity: 1,
            unitPrice: Cents.create(0),
          },
        ],
      }),
    ).toThrow('price');
  });

  it('expira no instante exato do prazo', () => {
    const ficha = newFicha();
    expect(ficha.statusAt(new Date(NOW.getTime() + DAY - 1))).toBe(
      FichaStatus.AWAITING_REDEEM,
    );
    expect(ficha.statusAt(new Date(NOW.getTime() + DAY))).toBe(
      FichaStatus.EXPIRED,
    );
  });

  it('a leitura grava pedido, operador e instante', () => {
    const ficha = newFicha();
    const at = new Date(NOW.getTime() + 1000);
    ficha.redeem({
      now: at,
      shopId: new Id('1'),
      operator: 'op-9',
      orderId: new Id('o-1'),
    });
    const json = ficha.toJSON();
    expect(json.redeemedAt).toEqual(at);
    expect(json.redeemedBy).toBe('op-9');
    expect(json.orderId).toBe('o-1');
    expect(ficha.statusAt(new Date(NOW.getTime() + 2 * DAY))).toBe(
      FichaStatus.REDEEMED,
    );
  });

  it('recusa leitura de outra loja, expirada ou repetida', () => {
    const redeem = (ficha: Ficha, now: Date, shopId = 1) =>
      ficha.redeem({
        now,
        shopId: new Id(String(shopId)),
        operator: 'op',
        orderId: new Id('o'),
      });

    expect(() => redeem(newFicha(), NOW, 2)).toThrow(FichaWrongShopError);
    expect(() => redeem(newFicha(), new Date(NOW.getTime() + DAY))).toThrow(
      FichaExpiredError,
    );
    const lida = newFicha();
    redeem(lida, NOW);
    expect(() => redeem(lida, NOW)).toThrow(FichaAlreadyRedeemedError);
  });

  it('fromJSON reidrata o mesmo estado', () => {
    const ficha = newFicha();
    ficha.redeem({
      now: NOW,
      shopId: new Id('1'),
      operator: 'op',
      orderId: new Id('o'),
    });
    const copy = Ficha.fromJSON(ficha.toJSON());
    expect(copy.toJSON()).toEqual(ficha.toJSON());
  });
});

describe('Ficha — método de pagamento (ADR-017)', () => {
  it('congela a escolha e a devolve no toJSON', () => {
    const ficha = newFicha({
      payment: PaymentChoice.create(PaymentMethod.CARD, 'card-1'),
    });
    expect(ficha.payment?.method).toBe(PaymentMethod.CARD);
    const json = ficha.toJSON();
    expect(json.paymentMethod).toBe('CARD');
    expect(json.cardId).toBe('card-1');
    expect(Ficha.fromJSON(json).payment?.cardId).toBe('card-1');
  });

  it('sem escolha fica nula', () => {
    const json = newFicha().toJSON();
    expect(json.paymentMethod).toBeNull();
    expect(Ficha.fromJSON(json).payment).toBeNull();
  });
});
