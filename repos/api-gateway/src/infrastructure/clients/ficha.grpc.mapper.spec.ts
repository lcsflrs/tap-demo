import { describe, expect, it } from 'bun:test';
import type {
  FichaResponse,
  RedeemFichaResponse,
} from '@tap/contracts/order/v1';
import { PaymentMethod } from '@tap/contracts/order/v1';
import { PaymentMethodGql } from '../../application/ficha/dto/ficha.models';
import { OrderStatus } from '../../application/order/dto/order.model';
import {
  mapCreateFichaInputToProto,
  mapFichaFromProto,
  mapRedeemedFichaFromProto,
} from './ficha.grpc.mapper';

const BASE = {
  fichaId: 'f1',
  orderId: 'o1',
  correlationId: 'c1',
  totalInCents: 1100,
  alreadyRedeemed: true,
};

const map = (extra: Record<string, unknown>) =>
  mapRedeemedFichaFromProto({
    ...BASE,
    ...extra,
  } as never as RedeemFichaResponse);

describe('mapRedeemedFichaFromProto (US-30b)', () => {
  it('estado ausente ou UNSPECIFIED é erro de contrato, não valor errado', () => {
    expect(() => map({})).toThrow('unknown order status');
    expect(() => map({ orderStatus: 'ORDER_STATUS_UNSPECIFIED' })).toThrow(
      'unknown order status',
    );
  });

  it('fase UNSPECIFIED vira null; itens e motivo ausentes viram vazio e null', () => {
    const view = map({
      orderStatus: 'FAILED',
      failurePhase: 'ORDER_FAILURE_PHASE_UNSPECIFIED',
      failureReason: '',
    });
    expect(view.orderStatus).toBe(OrderStatus.FAILED);
    expect(view.failurePhase).toBeNull();
    expect(view.failureReason).toBeNull();
    expect(view.items).toEqual([]);
  });
});

describe('método de pagamento na ficha (US-32, ADR-017)', () => {
  const input = {
    shopId: 1,
    installments: 1,
    idempotencyKey: 'chave-0001',
    items: [{ productId: 'brahma', quantity: 2 }],
  };

  it('sem método o pedido gRPC é o de antes', () => {
    const req = mapCreateFichaInputToProto(7, input);
    expect('paymentMethod' in req).toBe(false);
    expect('cardId' in req).toBe(false);
  });

  it('cartão vai com o id; a resposta volta com o método', () => {
    const req = mapCreateFichaInputToProto(7, {
      ...input,
      paymentMethod: PaymentMethodGql.CARD,
      cardId: 'card-1',
    });
    expect(req.paymentMethod).toBe(PaymentMethod.PAYMENT_METHOD_CARD);
    expect(req.cardId).toBe('card-1');

    const ficha = mapFichaFromProto({
      id: 'f',
      code: 'ABCD2345',
      shopId: 1,
      status: 'AWAITING_REDEEM',
      totalInCents: 1100,
      installments: 1,
      expiresAt: '2026-12-20T12:00:00.000Z',
      items: [],
      paymentMethod: PaymentMethod.PAYMENT_METHOD_BALANCE,
    } as never as FichaResponse);
    expect(ficha.paymentMethod).toBe(PaymentMethodGql.BALANCE);
    expect(ficha.cardId).toBeNull();
  });
});
