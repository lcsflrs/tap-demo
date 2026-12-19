import { randomUUID } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { Cents } from '@tap/kernel/domain';
import { Id } from '@tap/kernel/domain';
import { Order } from 'src/domain/model/order.aggregate';
import { OrderItem } from 'src/domain/model/order-item.entity';
import { CreateOrderInput } from '../dto/create-order.input';
import type { PricedOrderLine } from '../order-lines';
import type { PaymentChoice } from 'src/domain/model/payment-choice';

export function validateCreateOrderInput(input: CreateOrderInput): void {
  if (!Number.isInteger(input.customerId) || input.customerId <= 0) {
    throw new BadRequestException('customerId must be a positive integer');
  }
  if (!Number.isInteger(input.shopId) || input.shopId <= 0) {
    throw new BadRequestException('shopId must be a positive integer');
  }
  if (![1, 2, 3].includes(input.installments)) {
    throw new BadRequestException('installments must be 1, 2, or 3');
  }
}

/**
 * Monta o agregado `Order` com nome e preço do catálogo (US-22): o que o
 * cliente mandou de preço nunca chega aqui. Id do pedido = UUID novo.
 */
export function buildOrderFromCreateInput(
  input: CreateOrderInput,
  lines: PricedOrderLine[],
  payment: PaymentChoice | null = null,
): Order {
  validateCreateOrderInput(input);
  const orderId = new Id(randomUUID());
  const items = lines.map((line) =>
    OrderItem.create(
      orderId,
      new Id(line.productId),
      line.name,
      line.quantity,
      Cents.create(line.unitPriceInCents),
    ),
  );
  try {
    return Order.create(
      orderId,
      new Id(String(input.customerId)),
      new Id(String(input.shopId)),
      items,
      input.installments,
      payment,
    );
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Invalid order';
    throw new BadRequestException(message);
  }
}
