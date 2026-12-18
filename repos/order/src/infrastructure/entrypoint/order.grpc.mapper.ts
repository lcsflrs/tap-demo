import type {
  CreateOrderRequest,
  CreatedOrderResponse,
  EventLogEntryProto,
  GetEventTimelineResponse,
  OrderFailurePhaseProto,
  OrderResponse,
  OrderStatusProto,
} from '@tap/contracts/order/v1';
import type { CreatedOrderResult } from 'src/application/order/commands/create-order.handler';
import { EventLogEntry } from '@tap/kernel/application';
import { CreateOrderInput } from 'src/application/order/dto/create-order.input';
import { OrderModel } from 'src/application/order/dto/order.model';
export function mapProtoToCreateOrderInput(
  req: CreateOrderRequest,
): CreateOrderInput {
  return {
    customerId: req.customerId,
    shopId: req.shopId,
    installments: req.installments,
    idempotencyKey: req.idempotencyKey || undefined,
    // Nome e preço do request são ignorados (US-22); shop_product.id é só
    // fallback do product_id, resolvido em normalizeOrderLines.
    items: (req.items ?? []).map((item) => ({
      quantity: item.quantity,
      productId: item.productId || null,
      shopProduct: item.shopProduct?.id ? { id: item.shopProduct.id } : null,
    })),
  };
}

export function mapCreatedOrderToProto(
  result: CreatedOrderResult,
): CreatedOrderResponse {
  return {
    id: result.id,
    status: result.status as OrderStatusProto,
    totalInCents: result.totalInCents,
    correlationId: result.correlationId,
  };
}

export function mapOrderModelToProto(order: OrderModel): OrderResponse {
  return {
    id: order.id,
    status: order.status as OrderStatusProto,
    totalInCents: order.totalInCents,
    installments: order.installments,
    failureReason: order.failureReason ?? undefined,
    failurePhase: order.failurePhase
      ? (order.failurePhase as OrderFailurePhaseProto)
      : undefined,
  };
}

export function mapEventLogToProto(entry: EventLogEntry): EventLogEntryProto {
  return {
    eventId: entry.eventId,
    eventType: entry.eventType,
    eventVersion: entry.eventVersion,
    producer: entry.producer,
    correlationId: entry.correlationId,
    causationId: entry.causationId ?? undefined,
    occurredAt: entry.occurredAt.toISOString(),
    payloadJson: entry.payloadJson,
    metadataJson: entry.metadataJson ?? undefined,
    orderId: entry.orderId ?? undefined,
  };
}

export function mapEventTimelineToProto(
  entries: EventLogEntry[],
): GetEventTimelineResponse {
  return { entries: entries.map(mapEventLogToProto) };
}
