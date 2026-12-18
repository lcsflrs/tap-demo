import { afterEach, describe, expect, it, jest } from 'bun:test';
import { status } from '@grpc/grpc-js';
import {
  BadRequestException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ClientGrpc } from '@nestjs/microservices';
import type { CreateOrderRequest } from '@tap/contracts/order/v1';
import { Observable, of, throwError } from 'rxjs';
import type { CreateOrderInput } from '../../application/order/dto/create-order.input';
import { OrderClient } from './order.client';

function clientWith(
  createOrder: (req: CreateOrderRequest) => Observable<unknown>,
) {
  const service = { createOrder: jest.fn(createOrder) };
  const client = new OrderClient({
    getService: () => service,
  } as unknown as ClientGrpc);
  client.onModuleInit();
  return { client, service };
}

const created = () =>
  of({
    id: 'o1',
    status: 'PROCESSING',
    totalInCents: 1100,
    correlationId: 'c1',
  });

function input(items: CreateOrderInput['items']): CreateOrderInput {
  return { shopId: 1, installments: 1, items } as CreateOrderInput;
}

describe('OrderClient.createOrder — catálogo no backend (US-22)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('manda só produto e quantidade; preço e nome do cliente não vão ao fio', async () => {
    const { client, service } = clientWith(created);
    await client.createOrder(
      7,
      input([
        {
          productId: 'demo-brahma-350',
          quantity: 2,
          productPriceInCents: 1,
          shopProduct: { id: 'outro', name: 'Adulterado', priceInCents: 1 },
        },
        { shopProduct: { id: 'legado' }, quantity: 1 },
      ]),
    );
    const sent = service.createOrder.mock.calls[0][0];
    expect(sent.customerId).toBe(7);
    expect(sent.items).toEqual([
      {
        productId: 'demo-brahma-350',
        quantity: 2,
        productPriceInCents: 0,
        shopProduct: undefined,
      },
      {
        productId: 'legado',
        quantity: 1,
        productPriceInCents: 0,
        shopProduct: undefined,
      },
    ]);
  });

  it('INVALID_ARGUMENT do order (produto fora do catálogo) vira 400', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { client } = clientWith(() =>
      // Formato real do ServiceError do grpc-js: message com prefixo.
      throwError(() => ({
        code: status.INVALID_ARGUMENT,
        details: 'product x is not offered by shop 1',
        message: '3 INVALID_ARGUMENT: product x is not offered by shop 1',
      })),
    );
    const err = await client
      .createOrder(7, input([{ productId: 'x', quantity: 1 }]))
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as Error).message).toBe('product x is not offered by shop 1');
  });

  it('UNAVAILABLE (catálogo fora) vira 503', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { client } = clientWith(() =>
      throwError(() => ({ code: status.UNAVAILABLE, details: 'down' })),
    );
    await expect(
      client.createOrder(7, input([{ productId: 'x', quantity: 1 }])),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
