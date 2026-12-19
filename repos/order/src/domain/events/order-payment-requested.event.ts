import { DomainEvent } from '@tap/kernel/domain';
import { ORDER_PAYMENT_REQUESTED_ROUTING_KEY } from './routing-keys';
import type { PaymentRequestedPayload } from './saga-command.payload';

export class OrderPaymentRequestedEvent extends DomainEvent<PaymentRequestedPayload> {
  static readonly EVENT_TYPE = ORDER_PAYMENT_REQUESTED_ROUTING_KEY;
  static readonly EVENT_VERSION = 1;

  constructor(readonly payload: PaymentRequestedPayload) {
    super();
  }

  get eventType(): string {
    return OrderPaymentRequestedEvent.EVENT_TYPE;
  }

  get eventVersion(): number {
    return OrderPaymentRequestedEvent.EVENT_VERSION;
  }

  get aggregateType(): string {
    return 'Order';
  }

  get aggregateId(): string {
    return this.payload.orderId;
  }

  toPayload(): PaymentRequestedPayload {
    return this.payload;
  }
}
