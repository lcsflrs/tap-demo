import { describe, expect, it, jest } from 'bun:test';
import { NotFoundException } from '@nestjs/common';
import type { OrderRepository } from 'src/domain/repositories/order.repository';
import {
  createTestOrder,
  FIXTURE_CUSTOMER_ID,
  FIXTURE_ORDER_ID,
} from '../../../../test/fixtures/order.fixture';
import { ANY_READER } from '../../@shared/order-read-scope';
import { OrderByIdHandler, OrderByIdQuery } from './order-by-id.handler';

function handlerWith(found: boolean) {
  const repository = {
    findById: jest.fn(async () => (found ? createTestOrder() : null)),
  } as unknown as OrderRepository;
  return new OrderByIdHandler(repository);
}

async function errorOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (err: unknown) => err,
  );
}

const owner = Number(FIXTURE_CUSTOMER_ID);

describe('OrderByIdHandler — dono (US-21)', () => {
  it('o dono lê o próprio pedido (customerId gravado como string)', async () => {
    const result = await handlerWith(true).execute(
      new OrderByIdQuery(FIXTURE_ORDER_ID, {
        kind: 'customer',
        customerId: owner,
      }),
    );
    expect(result.id).toBe(FIXTURE_ORDER_ID);
  });

  it('outro cliente recebe o mesmo erro de um id inexistente', async () => {
    const alheio = await errorOf(
      handlerWith(true).execute(
        new OrderByIdQuery(FIXTURE_ORDER_ID, {
          kind: 'customer',
          customerId: owner + 1,
        }),
      ),
    );
    const inexistente = await errorOf(
      handlerWith(false).execute(
        new OrderByIdQuery(FIXTURE_ORDER_ID, {
          kind: 'customer',
          customerId: owner,
        }),
      ),
    );
    expect(alheio).toBeInstanceOf(NotFoundException);
    expect(inexistente).toBeInstanceOf(NotFoundException);
    expect((alheio as Error).message).toBe((inexistente as Error).message);
  });

  it('escopo any (GraphQL de debug) lê sem dono', async () => {
    const result = await handlerWith(true).execute(
      new OrderByIdQuery(FIXTURE_ORDER_ID, ANY_READER),
    );
    expect(result.id).toBe(FIXTURE_ORDER_ID);
  });
});
