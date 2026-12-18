import { afterEach, describe, expect, it, jest } from 'bun:test';
import { status } from '@grpc/grpc-js';
import { Logger, ServiceUnavailableException } from '@nestjs/common';
import type { ClientGrpc } from '@nestjs/microservices';
import { NEVER, Observable, of, throwError } from 'rxjs';
import { InventoryCatalogClient } from './inventory-catalog.client';

function clientWith(response: () => Observable<unknown>) {
  const service = { getShopOffers: jest.fn(response) };
  const grpc = { getService: () => service } as unknown as ClientGrpc;
  const client = new InventoryCatalogClient(grpc);
  client.onModuleInit();
  return { client, service };
}

describe('InventoryCatalogClient (US-22)', () => {
  const previous = process.env.INVENTORY_GRPC_TIMEOUT_MS;
  afterEach(() => {
    if (previous === undefined) delete process.env.INVENTORY_GRPC_TIMEOUT_MS;
    else process.env.INVENTORY_GRPC_TIMEOUT_MS = previous;
    jest.restoreAllMocks();
  });

  it('pede as ofertas da loja e devolve o que o inventory respondeu', async () => {
    const offer = {
      productId: 'p1',
      name: 'P1',
      priceInCents: 500,
      active: true,
    };
    const { client, service } = clientWith(() => of({ offers: [offer] }));

    expect(await client.offersFor(3, ['p1', 'p2'])).toEqual([offer]);
    expect(service.getShopOffers).toHaveBeenCalledWith({
      shopId: 3,
      productIds: ['p1', 'p2'],
    });
  });

  const failures: [string, () => Observable<unknown>][] = [
    [
      'UNAVAILABLE',
      () => throwError(() => ({ code: status.UNAVAILABLE, details: 'down' })),
    ],
    [
      'INTERNAL com detalhe interno',
      () =>
        throwError(() => ({ code: status.INTERNAL, details: 'segredo do db' })),
    ],
    [
      'INVALID_ARGUMENT',
      () => throwError(() => ({ code: status.INVALID_ARGUMENT })),
    ],
  ];

  it.each(failures)(
    '%s vira 503 sem a mensagem do inventory',
    async (_l, r) => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const { client } = clientWith(r);
      const err = await client.offersFor(1, ['p1']).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(ServiceUnavailableException);
      expect((err as Error).message).toBe('product catalog unavailable');
    },
  );

  it('timeout (INVENTORY_GRPC_TIMEOUT_MS) vira 503', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    process.env.INVENTORY_GRPC_TIMEOUT_MS = '20';
    const { client } = clientWith(() => NEVER);
    const started = Date.now();
    await expect(client.offersFor(1, ['p1'])).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
