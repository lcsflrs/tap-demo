import { describe, expect, it } from 'bun:test';
import { Order } from './order.aggregate';
import { PaymentChoice, PaymentMethod } from './payment-choice';
import { makeCreateOrderParams } from '../../../test/fixtures/order.fixture';

function orderWith(payment: PaymentChoice | null): Order {
  const p = makeCreateOrderParams(1);
  return Order.create(
    p.orderId,
    p.customerId,
    p.shopId,
    p.items,
    p.installments,
    payment,
  );
}

function payloadsAfterReserve(order: Order) {
  order.pullDomainEvents();
  order.requestInventoryReservation();
  order.onInventoryReserved();
  return order.pullDomainEvents().map((e) => ({
    type: e.eventType,
    payload: e.toPayload() as Record<string, unknown>,
  }));
}

describe('método de pagamento no pedido (ADR-017)', () => {
  it('order.payment-requested leva o cartão escolhido', () => {
    const events = payloadsAfterReserve(
      orderWith(PaymentChoice.create(PaymentMethod.CARD, 'card-9')),
    );
    const payment = events.find((e) => e.type === 'order.payment-requested');
    expect(payment?.payload.paymentMethod).toBe('CARD');
    expect(payment?.payload.cardId).toBe('card-9');
  });

  it('saldo vai sem cardId; os outros comandos não levam o método', () => {
    const events = payloadsAfterReserve(
      orderWith(PaymentChoice.create(PaymentMethod.BALANCE, null)),
    );
    const payment = events.find((e) => e.type === 'order.payment-requested');
    expect(payment?.payload.paymentMethod).toBe('BALANCE');
    expect('cardId' in (payment?.payload ?? {})).toBe(false);
    const reservation = events.find(
      (e) => e.type === 'order.inventory-reservation-requested',
    );
    expect('paymentMethod' in (reservation?.payload ?? {})).toBe(false);
  });

  it('sem escolha, o comando é o de antes', () => {
    const events = payloadsAfterReserve(orderWith(null));
    const payment = events.find((e) => e.type === 'order.payment-requested');
    expect('paymentMethod' in (payment?.payload ?? {})).toBe(false);
  });

  it('a escolha sobrevive a toJSON/fromJSON', () => {
    const order = orderWith(PaymentChoice.create(PaymentMethod.CARD, 'card-9'));
    const json = order.toJSON();
    expect(json.paymentMethod).toBe(PaymentMethod.CARD);
    const restored = Order.fromJSON({
      ...json,
      sagaStepChangedAt: new Date(),
      sagaStepTimeouts: 0,
    });
    expect(restored.payment?.cardId).toBe('card-9');
  });
});
