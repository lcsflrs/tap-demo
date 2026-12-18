import { describe, expect, it } from 'bun:test';
import { BadRequestException } from '@nestjs/common';
import type { CreateOrderInput } from '../dto/create-order.input';
import { validateCreateOrderInput } from './create-order.factory';

function input(customerId: number): CreateOrderInput {
  return {
    customerId,
    shopId: 1,
    installments: 1,
    items: [
      {
        quantity: 1,
        productPriceInCents: 100,
        shopProduct: { id: 'p1', name: 'p', shopId: 1, priceInCents: 100 },
      },
    ],
  } as CreateOrderInput;
}

describe('validateCreateOrderInput — customerId (US-21)', () => {
  it.each([0, -1, 1.5])('recusa customerId %p', (customerId) => {
    expect(() => validateCreateOrderInput(input(customerId))).toThrow(
      BadRequestException,
    );
  });

  it('aceita customerId inteiro positivo', () => {
    expect(() => validateCreateOrderInput(input(7))).not.toThrow();
  });
});
