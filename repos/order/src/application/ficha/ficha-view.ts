import { PreconditionFailedException } from '@nestjs/common';
import { Id } from '@tap/kernel/domain';
import { Ficha } from 'src/domain/model/ficha.aggregate';
import { Order } from 'src/domain/model/order.aggregate';
import { OrderFailurePhase } from 'src/domain/model/order-failure-phase.enum';
import { OrderStatus } from 'src/domain/model/order-status.enum';
import { OrderRepository } from 'src/domain/repositories/order.repository';
import { FichaStatus } from 'src/domain/model/ficha-status.enum';

/** Ficha como o handler a devolve ao controller (fronteira: primitivos). */
export type FichaView = {
  id: string;
  code: string;
  shopId: number;
  status: FichaStatus;
  totalInCents: number;
  installments: number;
  expiresAt: Date;
  items: {
    productId: string;
    productName: string;
    quantity: number;
    unitPriceInCents: number;
  }[];
  orderId: string | null;
  correlationId: string | null;
  paymentMethod: string | null;
  cardId: string | null;
};

export function toFichaView(
  ficha: Ficha,
  now: Date,
  correlationId: string | null = null,
): FichaView {
  const json = ficha.toJSON();
  return {
    id: json.id,
    code: json.code,
    shopId: json.shopId,
    status: ficha.statusAt(now),
    totalInCents: json.totalInCents,
    installments: json.installments,
    expiresAt: json.expiresAt,
    items: json.items,
    orderId: json.orderId,
    correlationId,
    paymentMethod: json.paymentMethod ?? null,
    cardId: json.cardId ?? null,
  };
}

/**
 * Visão da ficha com o `correlationId` do pedido quando ela já foi lida, para
 * o cliente assinar a saga (o mesmo em `ficha(id)` e no replay do checkout).
 */
export async function fichaViewWithOrder(
  ficha: Ficha,
  orders: OrderRepository,
  now: Date,
): Promise<FichaView> {
  if (!ficha.isRedeemed) return toFichaView(ficha, now);
  const lookup = await orders.findByIdempotencyKey(
    ficha.customerId.toJSON(),
    orderKeyForFicha(ficha.id.toJSON()),
  );
  return toFichaView(ficha, now, lookup?.correlationId ?? null);
}

/**
 * O que o balcão vê de uma ficha lida (ADR-016): o que entregar e o estado do
 * pedido agora. Entrega só em `COMPLETED`.
 */
export type CounterFichaView = {
  fichaId: string;
  orderId: string;
  correlationId: string;
  totalInCents: number;
  alreadyRedeemed: boolean;
  items: FichaView['items'];
  orderStatus: OrderStatus;
  failurePhase: OrderFailurePhase | null;
  failureReason: string | null;
};

export function toCounterFichaView(
  ficha: Ficha,
  order: Order,
  correlationId: string,
  alreadyRedeemed: boolean,
): CounterFichaView {
  return {
    fichaId: ficha.id.toJSON(),
    orderId: order.id.toJSON(),
    correlationId,
    totalInCents: order.totalInCents.value,
    alreadyRedeemed,
    items: ficha.toJSON().items,
    orderStatus: order.status,
    failurePhase: order.failurePhase,
    failureReason: order.failureReason,
  };
}

/**
 * Visão do balcão de uma ficha já lida, desde que o balcão seja da loja dela.
 * Serve à releitura (`RedeemFicha`) e à consulta (`GetCounterFicha`).
 */
export async function redeemedCounterView(
  ficha: Ficha,
  shopId: number,
  orders: OrderRepository,
  alreadyRedeemed: boolean,
): Promise<CounterFichaView> {
  if (!ficha.shopId.equals(new Id(String(shopId)))) {
    throw new PreconditionFailedException('FICHA_WRONG_SHOP');
  }
  const fichaId = ficha.id.toJSON();
  const lookup = await orders.findByIdempotencyKey(
    ficha.customerId.toJSON(),
    orderKeyForFicha(fichaId),
  );
  if (!lookup) {
    throw new Error(`Ficha ${fichaId} is redeemed but its order is missing`);
  }
  return toCounterFichaView(
    ficha,
    lookup.order,
    lookup.correlationId ?? '',
    alreadyRedeemed,
  );
}

/**
 * Chave do `Order` criado na leitura: segunda trava contra pedido duplicado.
 * O `:` fica fora do padrão da chave do `createOrder`, então o cliente não
 * consegue ocupá-la antes da leitura.
 */
export function orderKeyForFicha(fichaId: string): string {
  return `ficha:${fichaId}`;
}
