import type {
  CreateOrderRequest,
  CreatedOrderResponse,
  EventLogEntryProto,
  OrderResponse,
} from '@tap/contracts/order/v1';
import { EventLogEntry } from '../../application/event-log/dto/event-log-entry.model';
import { CreateOrderInput } from '../../application/order/dto/create-order.input';
import { CreatedOrder } from '../../application/order/dto/created-order.model';
import {
  OrderFailurePhase,
  OrderModel,
  OrderStatus,
} from '../../application/order/dto/order.model';

/** `customerId` vem do JWT, nunca do input (US-21). */
export function mapCreateOrderInputToProto(
  customerId: number,
  input: CreateOrderInput,
): CreateOrderRequest {
  return {
    customerId,
    shopId: input.shopId,
    installments: input.installments,
    idempotencyKey: input.idempotencyKey ?? undefined,
    // Só produto e quantidade (US-22); o order resolve nome e preço no
    // catálogo. shopProduct.id segue como fallback para clientes antigos.
    items: input.items.map((item) => ({
      quantity: item.quantity,
      productId: item.productId?.trim() || item.shopProduct?.id || '',
      productPriceInCents: 0,
      shopProduct: undefined,
    })),
  };
}

export function mapCreatedOrderFromProto(
  response: CreatedOrderResponse,
): CreatedOrder {
  return {
    id: response.id,
    status: response.status as OrderStatus,
    totalInCents: response.totalInCents,
    correlationId: response.correlationId,
  };
}

export function mapOrderFromProto(response: OrderResponse): OrderModel {
  return {
    id: response.id,
    status: response.status as OrderStatus,
    totalInCents: response.totalInCents,
    installments: response.installments,
    failureReason: response.failureReason ?? null,
    failurePhase: response.failurePhase
      ? (response.failurePhase as OrderFailurePhase)
      : null,
  };
}

export function mapEventLogEntryFromProto(
  entry: EventLogEntryProto,
): EventLogEntry {
  return {
    eventId: entry.eventId,
    eventType: entry.eventType,
    eventVersion: entry.eventVersion,
    producer: entry.producer,
    correlationId: entry.correlationId,
    causationId: entry.causationId ?? null,
    occurredAt: new Date(entry.occurredAt),
    payloadJson: entry.payloadJson,
    metadataJson: entry.metadataJson ?? null,
    orderId: entry.orderId ?? null,
  };
}
