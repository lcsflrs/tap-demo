import type {
  CreateFichaRequest,
  FichaResponse,
  RedeemFichaResponse,
} from '@tap/contracts/order/v1';
import {
  FichaStatus as FichaStatusProto,
  OrderFailurePhase as OrderFailurePhaseProto,
  OrderStatus as OrderStatusProto,
} from '@tap/contracts/order/v1';
import type { RedeemedFicha } from 'src/application/ficha/commands/redeem-ficha.handler';
import type { CreateFichaInput } from 'src/application/ficha/commands/create-ficha.handler';
import type { FichaView } from 'src/application/ficha/ficha-view';
import { FichaStatus } from 'src/domain/model/ficha-status.enum';

const STATUS: Record<FichaStatus, FichaStatusProto> = {
  [FichaStatus.AWAITING_REDEEM]: FichaStatusProto.AWAITING_REDEEM,
  [FichaStatus.REDEEMED]: FichaStatusProto.REDEEMED,
  [FichaStatus.EXPIRED]: FichaStatusProto.EXPIRED,
};

export function mapProtoToCreateFichaInput(
  req: CreateFichaRequest,
): CreateFichaInput {
  return {
    customerId: req.customerId,
    shopId: req.shopId,
    installments: req.installments,
    idempotencyKey: req.idempotencyKey ?? '',
    items: (req.items ?? []).map((item) => ({
      productId: item.productId,
      quantity: item.quantity,
    })),
  };
}

export function mapFichaViewToProto(view: FichaView): FichaResponse {
  return {
    id: view.id,
    code: view.code,
    shopId: view.shopId,
    status: STATUS[view.status],
    totalInCents: view.totalInCents,
    installments: view.installments,
    expiresAt: view.expiresAt.toISOString(),
    items: view.items.map((item) => ({ ...item })),
    orderId: view.orderId ?? undefined,
    correlationId: view.correlationId ?? undefined,
  };
}

export function mapRedeemedFichaToProto(
  result: RedeemedFicha,
): RedeemFichaResponse {
  return {
    fichaId: result.fichaId,
    orderId: result.orderId,
    correlationId: result.correlationId,
    totalInCents: result.totalInCents,
    alreadyRedeemed: result.alreadyRedeemed,
    items: result.items.map((item) => ({ ...item })),
    orderStatus: result.orderStatus as unknown as OrderStatusProto,
    failurePhase: result.failurePhase
      ? (result.failurePhase as unknown as OrderFailurePhaseProto)
      : undefined,
    failureReason: result.failureReason ?? undefined,
  };
}
