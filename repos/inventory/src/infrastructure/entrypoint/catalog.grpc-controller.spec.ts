import { describe, expect, it, jest } from 'bun:test';
import type { QueryBus } from '@nestjs/cqrs';
import { ShopOffersQuery } from 'src/application/catalog/queries/shop-offers.handler';
import { CatalogGrpcController } from './catalog.grpc-controller';

describe('CatalogGrpcController (US-22)', () => {
  it('repassa loja e ids à query e devolve as ofertas', async () => {
    const offers = [
      { productId: 'p1', name: 'P1', priceInCents: 500, active: true },
    ];
    const queryBus = {
      execute: jest.fn(async (query: unknown) => (query ? offers : [])),
    };
    const controller = new CatalogGrpcController(
      queryBus as unknown as QueryBus,
    );

    const response = await controller.getShopOffers({
      shopId: 3,
      productIds: ['p1'],
    });

    expect(response).toEqual({ offers });
    const query = queryBus.execute.mock.calls[0][0] as ShopOffersQuery;
    expect(query).toBeInstanceOf(ShopOffersQuery);
    expect(query.shopId).toBe(3);
    expect(query.productIds).toEqual(['p1']);
  });
});
