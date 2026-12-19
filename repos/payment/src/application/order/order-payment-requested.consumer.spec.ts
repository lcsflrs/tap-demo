import { describe, expect, it, jest } from 'bun:test';
import { ApprovePaymentCommand } from '../payment/commands/approve-payment.handler';
import { OrderPaymentRequestedConsumer } from './order-payment-requested.consumer';

describe('OrderPaymentRequestedConsumer (ADR-017)', () => {
  it('repassa o método, o cartão, o cliente e a data do comando ao handler', async () => {
    let handle: ((msg: unknown) => Promise<void>) | undefined;
    const rabbitmq = {
      subscribe: jest.fn(
        async (
          _q: string,
          _k: string[],
          fn: (msg: unknown) => Promise<void>,
        ) => {
          handle = fn;
        },
      ),
    };
    const commandBus = { execute: jest.fn(async () => undefined) };
    await new OrderPaymentRequestedConsumer(
      rabbitmq as never,
      commandBus as never,
    ).onModuleInit();

    const envelope = {
      eventId: '7f1d8c1e-5e3a-4d47-9a3b-1c2d3e4f5a6b',
      eventType: 'order.payment-requested',
      eventVersion: 1,
      occurredAt: '2026-12-19T12:00:00.000Z',
      producer: 'order-service',
      correlationId: 'corr-1',
      payload: {
        orderId: 'order-1',
        customerId: 7,
        shopId: 1,
        installments: 1,
        status: 'PROCESSING',
        items: [],
        totalInCents: 550,
        createdAt: '2026-12-19T12:00:00.000Z',
        paymentMethod: 'CARD',
        cardId: 'card-1',
      },
    };
    await handle!(envelope);

    const command = (commandBus.execute.mock.calls[0] as unknown[])[0];
    expect(command).toBeInstanceOf(ApprovePaymentCommand);
    expect((command as ApprovePaymentCommand).request).toEqual({
      customerId: 7,
      paymentMethod: 'CARD',
      cardId: 'card-1',
      createdAt: '2026-12-19T12:00:00.000Z',
    });
    expect((command as ApprovePaymentCommand).inboundEventId).toBe(
      envelope.eventId,
    );
  });
});
