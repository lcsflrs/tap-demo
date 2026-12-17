import { describe, it, expect } from 'bun:test';
import { OrderFailurePhase } from './order-failure-phase.enum';
import { OrderSagaStep } from './order-saga-step.enum';
import { OrderStatus } from './order-status.enum';
import type { Order } from './order.aggregate';
import {
  advanceOrderToStep,
  createTestOrder,
  expectDomainEventTypes,
} from '../../../test/fixtures/order.fixture';

const MAX_REEMITS = 2;

const RK = {
  SAGA_TIMED_OUT: 'order.saga-timed-out',
  INVENTORY_CONFIRMATION_REQUESTED: 'order.inventory-confirmation-requested',
  INVENTORY_RELEASE_REQUESTED: 'order.inventory-release-requested',
  ORDER_FAILED: 'order.failed',
} as const;

/** Corte no futuro: todo passo já começado conta como vencido. */
function later(): Date {
  return new Date(Date.now() + 60_000);
}

/** Simula a passagem do tempo: cada chamada usa um corte mais adiante. */
function expire(order: Order): void {
  order.onSagaTimeout(later(), MAX_REEMITS);
}

function orderAt(step: OrderSagaStep): Order {
  const order = createTestOrder();
  order.pullDomainEvents();
  advanceOrderToStep(order, step);
  return order;
}

describe('Order aggregate — timeout da saga (US-12)', () => {
  it('renova sagaStepChangedAt e zera o contador a cada troca de passo', () => {
    const order = orderAt(OrderSagaStep.AWAITING_PAYMENT);
    const before = order.sagaStepChangedAt;

    expire(order);

    expect(order.sagaStep).toBe(OrderSagaStep.AWAITING_RELEASE);
    expect(order.sagaStepChangedAt.getTime()).toBeGreaterThanOrEqual(
      before.getTime(),
    );
    expect(order.sagaStepTimeouts).toBe(0);
  });

  it('ignora o pedido cujo passo mudou depois do corte (varredura velha)', () => {
    const order = orderAt(OrderSagaStep.AWAITING_PAYMENT);
    const staleCutoff = new Date(order.sagaStepChangedAt.getTime() - 1);

    order.onSagaTimeout(staleCutoff, MAX_REEMITS);

    expect(order.pullDomainEvents()).toHaveLength(0);
    expect(order.sagaStep).toBe(OrderSagaStep.AWAITING_PAYMENT);
  });

  it('segunda chamada com o mesmo corte não avança de novo, em qualquer passo', () => {
    for (const step of [
      OrderSagaStep.AWAITING_RESERVE,
      OrderSagaStep.AWAITING_INVENTORY_RESULT,
      OrderSagaStep.AWAITING_PAYMENT,
      OrderSagaStep.AWAITING_CONFIRM,
      OrderSagaStep.AWAITING_RELEASE,
    ]) {
      // Como na varredura real: o passo começou antes do corte e a transição
      // feita pelo timeout grava um instante posterior a ele.
      const order = orderAt(step);
      Bun.sleepSync(2);
      const cutoff = new Date();
      Bun.sleepSync(2);
      order.onSagaTimeout(cutoff, MAX_REEMITS);
      const stepAfterFirst = order.sagaStep;
      const statusAfterFirst = order.status;
      order.pullDomainEvents();

      order.onSagaTimeout(cutoff, MAX_REEMITS);

      expect(order.pullDomainEvents()).toHaveLength(0);
      expect(order.sagaStep).toBe(stepAfterFirst);
      expect(order.status).toBe(statusAfterFirst);
    }
  });

  for (const step of [
    OrderSagaStep.AWAITING_RESERVE,
    OrderSagaStep.AWAITING_INVENTORY_RESULT,
  ]) {
    it(`${step}: falha com failurePhase INVENTORY, sem compensação`, () => {
      const order = orderAt(step);

      expire(order);
      const events = order.pullDomainEvents();

      expect(order.status).toBe(OrderStatus.FAILED);
      expect(order.sagaStep).toBe(OrderSagaStep.DONE);
      expect(order.failurePhase).toBe(OrderFailurePhase.INVENTORY);
      expect(order.failureReason).toStartWith('Saga timeout');
      expectDomainEventTypes(events, [RK.SAGA_TIMED_OUT, RK.ORDER_FAILED]);
      expect(events[0].toPayload()).toMatchObject({
        sagaStep: step,
        action: 'FAILED',
      });
    });
  }

  it('AWAITING_PAYMENT: inicia a compensação como em payment.failed', () => {
    const order = orderAt(OrderSagaStep.AWAITING_PAYMENT);

    expire(order);
    const events = order.pullDomainEvents();

    expect(order.status).toBe(OrderStatus.PROCESSING);
    expect(order.sagaStep).toBe(OrderSagaStep.AWAITING_RELEASE);
    expect(order.failureReason).toStartWith('Saga timeout');
    expectDomainEventTypes(events, [
      RK.SAGA_TIMED_OUT,
      RK.INVENTORY_RELEASE_REQUESTED,
    ]);
    expect(events[0].toPayload()).toMatchObject({
      action: 'COMPENSATION_REQUESTED',
    });
  });

  it('AWAITING_PAYMENT: o inventory.released depois do timeout fecha em FAILED/PAYMENT', () => {
    const order = orderAt(OrderSagaStep.AWAITING_PAYMENT);
    expire(order);
    order.pullDomainEvents();

    order.onInventoryReleased();

    expect(order.status).toBe(OrderStatus.FAILED);
    expect(order.failurePhase).toBe(OrderFailurePhase.PAYMENT);
    expect(order.failureReason).toStartWith('Saga timeout');
  });

  it('AWAITING_CONFIRM: reemite a confirmação e conta a tentativa', () => {
    const order = orderAt(OrderSagaStep.AWAITING_CONFIRM);

    expire(order);
    const events = order.pullDomainEvents();

    expect(order.sagaStep).toBe(OrderSagaStep.AWAITING_CONFIRM);
    expect(order.sagaStepTimeouts).toBe(1);
    expectDomainEventTypes(events, [
      RK.SAGA_TIMED_OUT,
      RK.INVENTORY_CONFIRMATION_REQUESTED,
    ]);
    expect(events[0].toPayload()).toMatchObject({
      action: 'CONFIRMATION_REEMITTED',
      attempt: 1,
    });
  });

  it('AWAITING_CONFIRM: no limite escala uma única vez e depois para', () => {
    const order = orderAt(OrderSagaStep.AWAITING_CONFIRM);
    for (let i = 0; i < MAX_REEMITS; i++) expire(order);
    order.pullDomainEvents();

    expire(order);
    const escalation = order.pullDomainEvents();
    expire(order);

    expectDomainEventTypes(escalation, [RK.SAGA_TIMED_OUT]);
    expect(escalation[0].toPayload()).toMatchObject({ action: 'ESCALATED' });
    expect(order.pullDomainEvents()).toHaveLength(0);
    expect(order.status).toBe(OrderStatus.PROCESSING);
    expect(order.sagaStep).toBe(OrderSagaStep.AWAITING_CONFIRM);
    expect(order.sagaStepTimeouts).toBe(MAX_REEMITS + 1);
  });

  it('AWAITING_RELEASE: reemite a liberação até o limite', () => {
    const order = orderAt(OrderSagaStep.AWAITING_RELEASE);

    expire(order);
    const events = order.pullDomainEvents();

    expect(order.status).toBe(OrderStatus.PROCESSING);
    expect(order.sagaStep).toBe(OrderSagaStep.AWAITING_RELEASE);
    expectDomainEventTypes(events, [
      RK.SAGA_TIMED_OUT,
      RK.INVENTORY_RELEASE_REQUESTED,
    ]);
    expect(events[0].toPayload()).toMatchObject({
      action: 'RELEASE_REEMITTED',
      attempt: 1,
    });
  });

  it('AWAITING_RELEASE: esgotadas as reemissões, falha com failurePhase PAYMENT', () => {
    const order = orderAt(OrderSagaStep.AWAITING_RELEASE);
    for (let i = 0; i < MAX_REEMITS; i++) expire(order);
    order.pullDomainEvents();

    expire(order);
    const events = order.pullDomainEvents();

    expect(order.status).toBe(OrderStatus.FAILED);
    expect(order.failurePhase).toBe(OrderFailurePhase.PAYMENT);
    expect(order.failureReason).toContain('não confirmada');
    expect(order.failureReason).toContain('Payment declined');
    expectDomainEventTypes(events, [RK.SAGA_TIMED_OUT, RK.ORDER_FAILED]);
  });

  it('pedido terminal nunca é tocado', () => {
    const order = orderAt(OrderSagaStep.AWAITING_CONFIRM);
    order.onInventoryConfirmed();
    order.pullDomainEvents();

    expire(order);

    expect(order.pullDomainEvents()).toHaveLength(0);
    expect(order.status).toBe(OrderStatus.COMPLETED);
  });

  it('evento real atrasado depois do timeout é absorvido', () => {
    const order = orderAt(OrderSagaStep.AWAITING_INVENTORY_RESULT);
    expire(order);
    order.pullDomainEvents();

    order.onPaymentApproved();

    expect(order.pullDomainEvents()).toHaveLength(0);
    expect(order.status).toBe(OrderStatus.FAILED);
    expect(order.sagaStep).toBe(OrderSagaStep.DONE);
  });

  it('inventory.reserved atrasado depois do timeout pede a liberação da reserva', () => {
    const order = orderAt(OrderSagaStep.AWAITING_INVENTORY_RESULT);
    expire(order);
    order.pullDomainEvents();

    order.onInventoryReserved();
    const events = order.pullDomainEvents();

    expectDomainEventTypes(events, [RK.INVENTORY_RELEASE_REQUESTED]);
    expect(order.status).toBe(OrderStatus.FAILED);
    expect(order.sagaStep).toBe(OrderSagaStep.DONE);
  });

  it('inventory.reserved em pedido falho por recusa do inventory continua absorvido', () => {
    const order = orderAt(OrderSagaStep.AWAITING_INVENTORY_RESULT);
    order.onInventoryFailed('Inventory unavailable');
    order.pullDomainEvents();

    order.onInventoryReserved();

    expect(order.pullDomainEvents()).toHaveLength(0);
  });

  it('inventory.reserved em pedido falho por timeout na fase PAYMENT não pede nova liberação', () => {
    const order = orderAt(OrderSagaStep.AWAITING_RELEASE);
    for (let i = 0; i <= MAX_REEMITS; i++) expire(order);
    order.pullDomainEvents();

    order.onInventoryReserved();

    expect(order.failurePhase).toBe(OrderFailurePhase.PAYMENT);
    expect(order.pullDomainEvents()).toHaveLength(0);
  });

  it('maxReemits 0: confirmação escala e liberação falha no primeiro timeout', () => {
    const confirm = orderAt(OrderSagaStep.AWAITING_CONFIRM);
    confirm.onSagaTimeout(later(), 0);
    const release = orderAt(OrderSagaStep.AWAITING_RELEASE);
    release.onSagaTimeout(later(), 0);

    expect(confirm.pullDomainEvents()[0].toPayload()).toMatchObject({
      action: 'ESCALATED',
    });
    expect(release.status).toBe(OrderStatus.FAILED);
  });

  it('payment.approved atrasado durante a compensação por timeout é absorvido', () => {
    const order = orderAt(OrderSagaStep.AWAITING_PAYMENT);
    expire(order);
    order.pullDomainEvents();

    order.onPaymentApproved();

    expect(order.pullDomainEvents()).toHaveLength(0);
    expect(order.sagaStep).toBe(OrderSagaStep.AWAITING_RELEASE);
  });
});
