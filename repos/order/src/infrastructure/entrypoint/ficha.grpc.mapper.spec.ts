import { describe, expect, it } from 'bun:test';
import {
  FichaStatus as FichaStatusProto,
  OrderFailurePhase as OrderFailurePhaseProto,
  OrderStatus as OrderStatusProto,
  PaymentMethod as PaymentMethodProto,
} from '@tap/contracts/order/v1';
import { OrderFailurePhase } from 'src/domain/model/order-failure-phase.enum';
import { OrderStatus } from 'src/domain/model/order-status.enum';
import { FichaStatus } from 'src/domain/model/ficha-status.enum';
import {
  mapFichaViewToProto,
  mapProtoToCreateFichaInput,
  mapRedeemedFichaToProto,
} from './ficha.grpc.mapper';

describe('ficha.grpc.mapper (US-30b)', () => {
  it('mapeia a ficha para o proto, com data ISO e campos de leitura opcionais', () => {
    const proto = mapFichaViewToProto({
      id: 'f',
      code: 'ABCD2345',
      shopId: 1,
      status: FichaStatus.EXPIRED,
      totalInCents: 550,
      installments: 1,
      expiresAt: new Date('2026-12-20T12:00:00Z'),
      items: [
        {
          productId: 'p',
          productName: 'P',
          quantity: 1,
          unitPriceInCents: 550,
        },
      ],
      orderId: null,
      correlationId: null,
      paymentMethod: null,
      cardId: null,
    });
    expect(proto.status).toBe(FichaStatusProto.EXPIRED);
    expect(proto.paymentMethod).toBeUndefined();
    expect(proto.expiresAt).toBe('2026-12-20T12:00:00.000Z');
    expect(proto.orderId).toBeUndefined();
    expect(proto.correlationId).toBeUndefined();
  });

  it('chave ausente no request vira texto vazio, que o handler recusa', () => {
    const input = mapProtoToCreateFichaInput({
      customerId: 7,
      shopId: 1,
      installments: 1,
      items: [{ productId: 'p', quantity: 2 }],
    } as never);
    expect(input.idempotencyKey).toBe('');
    expect(input.items).toEqual([{ productId: 'p', quantity: 2 }]);
  });

  it('mapeia a visão do balcão com itens e estado do pedido', () => {
    const item = {
      productId: 'p',
      productName: 'P',
      quantity: 2,
      unitPriceInCents: 550,
    };
    const base = {
      fichaId: 'f',
      orderId: 'o',
      correlationId: 'c',
      totalInCents: 1100,
      alreadyRedeemed: true,
      items: [item],
    };
    expect(
      mapRedeemedFichaToProto({
        ...base,
        orderStatus: OrderStatus.FAILED,
        failurePhase: OrderFailurePhase.PAYMENT,
        failureReason: 'declined',
      }),
    ).toEqual({
      ...base,
      orderStatus: OrderStatusProto.FAILED,
      failurePhase: OrderFailurePhaseProto.PAYMENT,
      failureReason: 'declined',
    });
    const done = mapRedeemedFichaToProto({
      ...base,
      orderStatus: OrderStatus.COMPLETED,
      failurePhase: null,
      failureReason: null,
    });
    expect(done.orderStatus).toBe(OrderStatusProto.COMPLETED);
    expect(done.failurePhase).toBeUndefined();
    expect(done.failureReason).toBeUndefined();
  });
});

describe('ficha.grpc.mapper — método de pagamento (US-32)', () => {
  const base = {
    customerId: 7,
    shopId: 1,
    installments: 1,
    idempotencyKey: 'k'.repeat(8),
    items: [],
  };

  it('UNSPECIFIED e ausente viram sem escolha; desconhecido vira erro no handler', () => {
    expect(mapProtoToCreateFichaInput({ ...base }).paymentMethod).toBeNull();
    expect(
      mapProtoToCreateFichaInput({
        ...base,
        paymentMethod: PaymentMethodProto.PAYMENT_METHOD_UNSPECIFIED,
      }).paymentMethod,
    ).toBeNull();
    expect(
      mapProtoToCreateFichaInput({
        ...base,
        paymentMethod: PaymentMethodProto.UNRECOGNIZED,
      }).paymentMethod,
    ).toBe('UNRECOGNIZED');
  });

  it('cartão vai e volta', () => {
    const input = mapProtoToCreateFichaInput({
      ...base,
      paymentMethod: PaymentMethodProto.PAYMENT_METHOD_CARD,
      cardId: 'card-1',
    });
    expect(input).toMatchObject({ paymentMethod: 'CARD', cardId: 'card-1' });
  });
});
