import { afterEach, describe, expect, it, jest } from 'bun:test';
import { status } from '@grpc/grpc-js';
import {
  BadGatewayException,
  BadRequestException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ClientGrpc } from '@nestjs/microservices';
import type { ListShopCatalogResponse } from '@tap/contracts/inventory/v1';
import { NEVER, Observable, of, throwError, TimeoutError } from 'rxjs';
import { InventoryClient } from './inventory.client';

function clientWith(
  listShopCatalog: (req: { shopId: number }) => Observable<unknown>,
  timeoutMs?: number,
) {
  const service = { listShopCatalog: jest.fn(listShopCatalog) };
  const client = new InventoryClient(
    { getService: () => service } as unknown as ClientGrpc,
    timeoutMs,
  );
  client.onModuleInit();
  return { client, service };
}

const response: ListShopCatalogResponse = {
  categories: [{ id: 'cervejas', title: 'Cervejas' }],
  items: [
    {
      productId: 'demo-brahma-350',
      name: 'Brahma Duplo Malte',
      categoryId: 'cervejas',
      dosage: '350 ml',
      containerType: 'Lata',
      priceInCents: 550,
    },
    {
      productId: 'sem-cat',
      name: 'Sem categoria',
      categoryId: '',
      dosage: '',
      containerType: '',
      priceInCents: 100,
    },
  ],
};

describe('InventoryClient.listShopCatalog (US-30a)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('repassa a loja e troca os campos vazios do proto por null', async () => {
    const { client, service } = clientWith(() => of(response));
    const catalog = await client.listShopCatalog(3);

    expect(service.listShopCatalog).toHaveBeenCalledWith({ shopId: 3 });
    expect(catalog.categories).toEqual(response.categories);
    expect(catalog.products).toEqual([
      {
        productId: 'demo-brahma-350',
        name: 'Brahma Duplo Malte',
        categoryId: 'cervejas',
        dosage: '350 ml',
        containerType: 'Lata',
        priceInCents: 550,
      },
      {
        productId: 'sem-cat',
        name: 'Sem categoria',
        categoryId: null,
        dosage: null,
        containerType: null,
        priceInCents: 100,
      },
    ]);
  });

  it('resposta sem listas vira catálogo vazio', async () => {
    const { client } = clientWith(() => of({}));
    expect(await client.listShopCatalog(1)).toEqual({
      categories: [],
      products: [],
    });
  });

  it.each([
    ['UNAVAILABLE', status.UNAVAILABLE],
    ['DEADLINE_EXCEEDED', status.DEADLINE_EXCEEDED],
  ])('%s do inventory vira 503', async (_name, code) => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { client } = clientWith(() =>
      throwError(() => ({ code, details: 'connect ECONNREFUSED 10.0.0.5' })),
    );
    const error = await client.listShopCatalog(1).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as Error).message).not.toContain('10.0.0.5');
  });

  it('timeout do cliente vira 503', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { client } = clientWith(() => throwError(() => new TimeoutError()));
    await expect(client.listShopCatalog(1)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('o inventory que não responde estoura o timeout e vira 503', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { client } = clientWith(() => NEVER, 20);
    await expect(client.listShopCatalog(1)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('INVALID_ARGUMENT vira 400 com a mensagem do inventory', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { client } = clientWith(() =>
      throwError(() => ({
        code: status.INVALID_ARGUMENT,
        details: 'shopId must be a positive integer',
      })),
    );
    const error = await client.listShopCatalog(0).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as Error).message).toBe('shopId must be a positive integer');
  });

  it('outro erro do inventory vira 502 sem ecoar o detalhe', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { client } = clientWith(() =>
      throwError(() => ({ code: status.INTERNAL, details: 'pg: relation x' })),
    );
    const error = await client.listShopCatalog(1).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BadGatewayException);
    expect((error as Error).message).not.toContain('pg:');
  });

  it('erro que não é gRPC vira 502', async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { client } = clientWith(() => throwError(() => new Error('boom')));
    await expect(client.listShopCatalog(1)).rejects.toBeInstanceOf(
      BadGatewayException,
    );
  });
});
