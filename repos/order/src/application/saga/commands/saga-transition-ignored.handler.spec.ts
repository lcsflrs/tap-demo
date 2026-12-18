import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test';
import { TransactionHost } from '@nestjs-cls/transactional';
import { Logger } from '@nestjs/common';
import { OrderSagaStep } from 'src/domain/model/order-saga-step.enum';
import type { Order } from 'src/domain/model/order.aggregate';
import {
  advanceOrderToStep,
  createTestOrder,
} from '../../../../test/fixtures/order.fixture';
import { SagaTransitionMonitor } from '../saga-transition-monitor';
import {
  AdvanceSagaOnInventoryReservedCommand,
  AdvanceSagaOnInventoryReservedHandler,
} from './advance-saga-on-inventory-reserved.handler';
import {
  AdvanceSagaOnPaymentApprovedCommand,
  AdvanceSagaOnPaymentApprovedHandler,
} from './advance-saga-on-payment-approved.handler';
import {
  CompensateOnPaymentFailedCommand,
  CompensateOnPaymentFailedHandler,
} from './compensate-on-payment-failed.handler';
import {
  CompleteOrderCommand,
  CompleteOrderHandler,
} from './complete-order.handler';
import {
  FailOrderOnInventoryFailedCommand,
  FailOrderOnInventoryFailedHandler,
} from './fail-order-on-inventory-failed.handler';
import {
  MarkOrderFailedCommand,
  MarkOrderFailedHandler,
} from './mark-order-failed.handler';
import {
  StartOrderSagaCommand,
  StartOrderSagaHandler,
} from './start-order-saga.handler';

type Handler = { execute(command: unknown): Promise<unknown> };
type HandlerClass = new (...args: never[]) => Handler;

function orderAt(step: OrderSagaStep): Order {
  const order = createTestOrder();
  order.pullDomainEvents();
  advanceOrderToStep(order, step);
  order.pullDomainEvents();
  return order;
}

function completed(): Order {
  const order = orderAt(OrderSagaStep.AWAITING_CONFIRM);
  order.onInventoryConfirmed();
  order.pullDomainEvents();
  return order;
}

function failedByInventory(): Order {
  const order = createTestOrder();
  order.requestInventoryReservation();
  order.onInventoryFailed('no stock');
  order.pullDomainEvents();
  return order;
}

function setup(Handler: HandlerClass, order: Order) {
  const repository = {
    findById: jest.fn(async () => order),
    update: jest.fn(async () => undefined),
  };
  const publisher = {
    publishFrom: jest.fn(
      async (source: Order, ctx: { correlationId: string }) => ({
        correlationId: ctx.correlationId,
        publishedCount: source.pullDomainEvents().length,
      }),
    ),
  };
  const dedupe = { tryMarkProcessed: jest.fn(async () => true) };
  const monitor = new SagaTransitionMonitor();
  const handler = new Handler(
    repository as never,
    publisher as never,
    dedupe as never,
    monitor as never,
  );
  return { handler, repository, publisher, monitor };
}

describe('Handlers da saga com transição ignorada', () => {
  let warn: ReturnType<typeof jest.spyOn>;
  let log: ReturnType<typeof jest.spyOn>;

  beforeEach(() => {
    jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
      withTransaction: (...args: unknown[]) =>
        (args.at(-1) as () => Promise<unknown>)(),
    } as never);
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    log = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const cases: Array<[string, HandlerClass, (id: string) => unknown]> = [
    [
      'order.created',
      StartOrderSagaHandler,
      (id) => new StartOrderSagaCommand(id, 'c', undefined, 'e1'),
    ],
    [
      'inventory.reserved',
      AdvanceSagaOnInventoryReservedHandler,
      (id) =>
        new AdvanceSagaOnInventoryReservedCommand(id, 'c', undefined, 'e1'),
    ],
    [
      'inventory.failed',
      FailOrderOnInventoryFailedHandler,
      (id) =>
        new FailOrderOnInventoryFailedCommand(id, 'r', 'c', undefined, 'e1'),
    ],
    [
      'payment.approved',
      AdvanceSagaOnPaymentApprovedHandler,
      (id) => new AdvanceSagaOnPaymentApprovedCommand(id, 'c', undefined, 'e1'),
    ],
    [
      'payment.failed',
      CompensateOnPaymentFailedHandler,
      (id) =>
        new CompensateOnPaymentFailedCommand(id, 'r', 'c', undefined, 'e1'),
    ],
    [
      'inventory.confirmed',
      CompleteOrderHandler,
      (id) => new CompleteOrderCommand(id, 'c', undefined, 'e1'),
    ],
    [
      'inventory.released',
      MarkOrderFailedHandler,
      (id) => new MarkOrderFailedCommand(id, 'c', 'r', undefined, 'e1'),
    ],
  ];

  it.each(cases)(
    '%s sobre pedido concluído: sem update, sem publish, log de tardio esperado',
    async (eventType, Handler, command) => {
      const order = completed();
      const { handler, repository, publisher, monitor } = setup(Handler, order);

      const result = await handler.execute(command(order.id.toJSON()));

      expect(result).toEqual({
        orderId: order.id.toJSON(),
        correlationId: 'c',
        publishedCount: 0,
      });
      expect(repository.update).not.toHaveBeenCalled();
      expect(publisher.publishFrom).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledTimes(1);
      expect(monitor.snapshot()).toEqual({ [`${eventType}:TERMINAL`]: 1 });
    },
  );

  it.each(cases)(
    '%s sobre pedido falho: sem update, TERMINAL_FAILED, warn só para payment.approved',
    async (eventType, Handler, command) => {
      const order = failedByInventory();
      const { handler, repository, publisher, monitor } = setup(Handler, order);

      await handler.execute(command(order.id.toJSON()));

      expect(repository.update).not.toHaveBeenCalled();
      expect(publisher.publishFrom).not.toHaveBeenCalled();
      expect(monitor.snapshot()).toEqual({
        [`${eventType}:TERMINAL_FAILED`]: 1,
      });
      expect(warn).toHaveBeenCalledTimes(
        eventType === 'payment.approved' ? 1 : 0,
      );
      expect(String((warn.mock.calls[0] ?? log.mock.calls[0])[0])).toContain(
        'eventId=e1',
      );
    },
  );

  it('inventory.reserved com o pedido em AWAITING_PAYMENT: warn identificável e version intacta', async () => {
    const order = orderAt(OrderSagaStep.AWAITING_PAYMENT);
    const { handler, repository } = setup(
      AdvanceSagaOnInventoryReservedHandler,
      order,
    );

    await handler.execute(
      new AdvanceSagaOnInventoryReservedCommand(
        order.id.toJSON(),
        'corr-9',
        undefined,
        'e1',
      ),
    );

    expect(repository.update).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0][0]);
    expect(message).toContain('UNEXPECTED_STEP');
    expect(message).toContain('eventType=inventory.reserved');
    expect(message).toContain(`orderId=${order.id.toJSON()}`);
    expect(message).toContain('sagaStep=AWAITING_PAYMENT');
    expect(message).toContain('correlationId=corr-9');
  });

  it('payment.approved sobre pedido falho vira warn (cobrança sobre pedido falho)', async () => {
    const order = failedByInventory();
    const { handler, monitor } = setup(
      AdvanceSagaOnPaymentApprovedHandler,
      order,
    );

    await handler.execute(
      new AdvanceSagaOnPaymentApprovedCommand(
        order.id.toJSON(),
        'c',
        undefined,
        'e1',
      ),
    );

    expect(warn).toHaveBeenCalledTimes(1);
    expect(monitor.snapshot()).toEqual({
      'payment.approved:TERMINAL_FAILED': 1,
    });
  });

  it('inventory.reserved depois da falha por timeout de inventory ainda grava e publica a liberação', async () => {
    const order = orderAt(OrderSagaStep.AWAITING_INVENTORY_RESULT);
    order.onSagaTimeout(new Date(Date.now() + 60_000), 3);
    order.pullDomainEvents();
    const { handler, repository, publisher } = setup(
      AdvanceSagaOnInventoryReservedHandler,
      order,
    );

    const result = await handler.execute(
      new AdvanceSagaOnInventoryReservedCommand(
        order.id.toJSON(),
        'c',
        undefined,
        'e1',
      ),
    );

    expect(repository.update).toHaveBeenCalledWith(order);
    expect(publisher.publishFrom).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ publishedCount: 1 });
    expect(warn).not.toHaveBeenCalled();
  });
});
