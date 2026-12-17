import { DomainEvent } from '@tap/kernel/domain';
import type { OrderSagaTimedOutPayload } from './order-saga-timed-out.payload';
import { ORDER_SAGA_TIMED_OUT_ROUTING_KEY } from './routing-keys';

/**
 * O watchdog expirou o passo da saga. Distingue no `eventTimeline` e no
 * `realtime` um pedido que falhou por timeout de um que falhou por recusa.
 */
export class OrderSagaTimedOutEvent extends DomainEvent<OrderSagaTimedOutPayload> {
  static readonly EVENT_TYPE = ORDER_SAGA_TIMED_OUT_ROUTING_KEY;
  static readonly EVENT_VERSION = 1;

  constructor(readonly payload: OrderSagaTimedOutPayload) {
    super();
  }

  get eventType(): string {
    return OrderSagaTimedOutEvent.EVENT_TYPE;
  }

  get eventVersion(): number {
    return OrderSagaTimedOutEvent.EVENT_VERSION;
  }

  get aggregateType(): string {
    return 'Order';
  }

  get aggregateId(): string {
    return this.payload.orderId;
  }

  toPayload(): OrderSagaTimedOutPayload {
    return this.payload;
  }
}
