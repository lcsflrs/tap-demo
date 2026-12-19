import type {
  CreateFichaRequest,
  FichaResponse,
  RedeemFichaResponse,
} from '@tap/contracts/order/v1';
import { PaymentMethod as PaymentMethodProto } from '@tap/contracts/order/v1';
import {
  CreateFichaInput,
  FichaModel,
  FichaStatusGql,
  PaymentMethodGql,
  RedeemedFichaModel,
} from '../../application/ficha/dto/ficha.models';
import {
  OrderFailurePhase,
  OrderStatus,
} from '../../application/order/dto/order.model';

const STATUSES = new Set<string>(Object.values(FichaStatusGql));
const ORDER_STATUSES = new Set<string>(Object.values(OrderStatus));
const FAILURE_PHASES = new Set<string>(Object.values(OrderFailurePhase));

const METHOD_TO_PROTO: Record<PaymentMethodGql, PaymentMethodProto> = {
  [PaymentMethodGql.BALANCE]: PaymentMethodProto.PAYMENT_METHOD_BALANCE,
  [PaymentMethodGql.CARD]: PaymentMethodProto.PAYMENT_METHOD_CARD,
};

function paymentMethodFromProto(
  method: PaymentMethodProto | undefined,
): PaymentMethodGql | null {
  if (method === PaymentMethodProto.PAYMENT_METHOD_BALANCE) {
    return PaymentMethodGql.BALANCE;
  }
  if (method === PaymentMethodProto.PAYMENT_METHOD_CARD) {
    return PaymentMethodGql.CARD;
  }
  return null;
}

/** O dono é o do token; método e cartão só quando escolhidos (ADR-017). */
export function mapCreateFichaInputToProto(
  customerId: number,
  input: CreateFichaInput,
): CreateFichaRequest {
  return {
    customerId,
    shopId: input.shopId,
    installments: input.installments,
    idempotencyKey: input.idempotencyKey,
    items: input.items.map((item) => ({
      productId: item.productId,
      quantity: item.quantity,
    })),
    ...(input.paymentMethod
      ? { paymentMethod: METHOD_TO_PROTO[input.paymentMethod] }
      : {}),
    ...(input.cardId ? { cardId: input.cardId } : {}),
  };
}

export function mapFichaFromProto(response: FichaResponse): FichaModel {
  if (!STATUSES.has(response.status)) {
    throw new Error(`unknown ficha status ${String(response.status)}`);
  }
  return {
    id: response.id,
    code: response.code,
    shopId: response.shopId,
    status: response.status as unknown as FichaStatusGql,
    totalInCents: response.totalInCents,
    installments: response.installments,
    expiresAt: new Date(response.expiresAt),
    items: (response.items ?? []).map((item) => ({
      productId: item.productId,
      productName: item.productName,
      quantity: item.quantity,
      unitPriceInCents: item.unitPriceInCents,
    })),
    orderId: response.orderId || null,
    correlationId: response.correlationId || null,
    paymentMethod: paymentMethodFromProto(response.paymentMethod),
    cardId: response.cardId || null,
  };
}

/** Leitura e consulta do balcão: o que entregar e o estado do pedido. */
export function mapRedeemedFichaFromProto(
  response: RedeemFichaResponse,
): RedeemedFichaModel {
  const orderStatus = String(response.orderStatus);
  if (!ORDER_STATUSES.has(orderStatus)) {
    throw new Error(`unknown order status ${orderStatus}`);
  }
  const phase =
    response.failurePhase === undefined ? null : String(response.failurePhase);
  return {
    fichaId: response.fichaId,
    orderId: response.orderId,
    correlationId: response.correlationId,
    totalInCents: response.totalInCents,
    alreadyRedeemed: response.alreadyRedeemed,
    items: (response.items ?? []).map((item) => ({
      productId: item.productId,
      productName: item.productName,
      quantity: item.quantity,
      unitPriceInCents: item.unitPriceInCents,
    })),
    orderStatus: orderStatus as OrderStatus,
    failurePhase:
      phase && FAILURE_PHASES.has(phase) ? (phase as OrderFailurePhase) : null,
    failureReason: response.failureReason || null,
  };
}
