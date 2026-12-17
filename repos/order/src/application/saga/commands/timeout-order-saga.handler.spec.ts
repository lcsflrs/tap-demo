import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test';
import { TransactionHost } from '@nestjs-cls/transactional';
import { NotFoundException } from '@nestjs/common';
import { OrderSagaStep } from 'src/domain/model/order-saga-step.enum';
import type { Order } from 'src/domain/model/order.aggregate';
import {
  advanceOrderToStep,
  createTestOrder,
} from '../../../../test/fixtures/order.fixture';
import {
  TimeoutOrderSagaCommand,
  TimeoutOrderSagaHandler,
} from './timeout-order-saga.handler';

const CUTOFF = new Date(Date.now() + 60_000);

function setup(order: Order | null) {
  const repository = {
    findById: jest.fn(async () => order),
    update: jest.fn(async () => undefined),
  };
  const publisher = {
    publishFrom: jest.fn(
      async (source: Order, ctx: { correlationId: string }) => {
        const events = source.pullDomainEvents();
        return {
          correlationId: ctx.correlationId,
          publishedCount: events.length,
        };
      },
    ),
  };
  const handler = new TimeoutOrderSagaHandler(
    repository as never,
    publisher as never,
  );
  return { handler, repository, publisher };
}

function orderAt(step: OrderSagaStep): Order {
  const order = createTestOrder();
  order.pullDomainEvents();
  advanceOrderToStep(order, step);
  return order;
}

describe('TimeoutOrderSagaHandler', () => {
  beforeEach(() => {
    jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
      withTransaction: (...args: unknown[]) => {
        const execute = args.at(-1) as () => Promise<unknown>;
        return execute();
      },
    } as never);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('expira o passo, grava e publica com o correlationId do pedido', async () => {
    const order = orderAt(OrderSagaStep.AWAITING_PAYMENT);
    const { handler, repository, publisher } = setup(order);

    const result = await handler.execute(
      new TimeoutOrderSagaCommand(order.id.toJSON(), 'corr-1', CUTOFF, 3),
    );

    expect(repository.update).toHaveBeenCalledWith(order);
    expect(publisher.publishFrom).toHaveBeenCalledTimes(1);
    const ctx = (publisher.publishFrom.mock.calls[0] as unknown[])[1];
    expect(ctx).toMatchObject({
      producer: 'order-service',
      correlationId: 'corr-1',
    });
    expect(result.publishedCount).toBe(2);
  });

  it('não grava nem publica quando o timeout não muda nada', async () => {
    const order = orderAt(OrderSagaStep.AWAITING_CONFIRM);
    order.onInventoryConfirmed();
    order.pullDomainEvents();
    const { handler, repository, publisher } = setup(order);

    const result = await handler.execute(
      new TimeoutOrderSagaCommand(order.id.toJSON(), 'corr-1', CUTOFF, 3),
    );

    expect(repository.update).not.toHaveBeenCalled();
    expect(publisher.publishFrom).not.toHaveBeenCalled();
    expect(result.publishedCount).toBe(0);
  });

  it('usa o orderId como correlationId quando o pedido não tem um', async () => {
    const order = orderAt(OrderSagaStep.AWAITING_INVENTORY_RESULT);
    const { handler, publisher } = setup(order);

    await handler.execute(
      new TimeoutOrderSagaCommand(order.id.toJSON(), null, CUTOFF, 3),
    );

    const ctx = (publisher.publishFrom.mock.calls[0] as unknown[])[1];
    expect(ctx).toMatchObject({ correlationId: order.id.toJSON() });
  });

  it('lança NotFoundException para pedido inexistente', async () => {
    const { handler } = setup(null);

    await expect(
      handler.execute(
        new TimeoutOrderSagaCommand('missing', 'corr-1', CUTOFF, 3),
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
