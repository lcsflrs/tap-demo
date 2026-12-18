import { DomainEvent, Id } from '@tap/kernel/domain';
import { INVENTORY_STOCK_ADJUSTED_ROUTING_KEY } from './routing-keys';
import { StockAdjustedPayload } from './stock-adjusted.payload';

/** Entrada ou ajuste de estoque de um produto numa loja. */
export class StockAdjustedEvent extends DomainEvent<StockAdjustedPayload> {
  static readonly EVENT_TYPE = INVENTORY_STOCK_ADJUSTED_ROUTING_KEY;
  static readonly EVENT_VERSION = 1;

  constructor(
    readonly shopId: Id,
    readonly productId: Id,
    readonly delta: number,
    readonly onHand: number,
    readonly reserved: number,
    readonly reason: string,
    readonly adjustedBy: string,
  ) {
    super();
  }

  get eventType(): string {
    return StockAdjustedEvent.EVENT_TYPE;
  }

  get eventVersion(): number {
    return StockAdjustedEvent.EVENT_VERSION;
  }

  get aggregateType(): string {
    return 'StockItem';
  }

  get aggregateId(): string {
    return `${this.shopId.toJSON()}:${this.productId.toJSON()}`;
  }

  toPayload(): StockAdjustedPayload {
    return {
      shopId: Number(this.shopId.toJSON()),
      productId: this.productId.toJSON(),
      delta: this.delta,
      onHand: this.onHand,
      reserved: this.reserved,
      reason: this.reason,
      adjustedBy: this.adjustedBy,
      adjustedAt: this.occurredAt.toISOString(),
    };
  }
}
