import { describe, expect, it, jest } from 'bun:test';
import type { QueryBus } from '@nestjs/cqrs';
import { ShopCatalogQuery } from 'src/application/catalog/queries/shop-catalog.handler';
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

  it('ListShopCatalog (US-30a): repassa a loja e troca nulos por vazio', async () => {
    const view = {
      categories: [{ id: 'cervejas', title: 'Cervejas' }],
      items: [
        {
          productId: 'p1',
          name: 'P1',
          categoryId: 'cervejas',
          dosage: '350 ml',
          containerType: 'Lata',
          priceInCents: 550,
        },
        {
          productId: 'p2',
          name: 'P2',
          categoryId: null,
          dosage: null,
          containerType: null,
          priceInCents: 400,
        },
      ],
    };
    const queryBus = {
      execute: jest.fn<(query: unknown) => Promise<typeof view>>(
        async () => view,
      ),
    };
    const controller = new CatalogGrpcController(
      queryBus as unknown as QueryBus,
    );

    const response = await controller.listShopCatalog({ shopId: 7 });

    expect(response.categories).toEqual(view.categories);
    expect(response.items).toEqual([
      view.items[0],
      {
        productId: 'p2',
        name: 'P2',
        categoryId: '',
        dosage: '',
        containerType: '',
        priceInCents: 400,
      },
    ]);
    const query = queryBus.execute.mock.calls[0][0] as ShopCatalogQuery;
    expect(query).toBeInstanceOf(ShopCatalogQuery);
    expect(query.shopId).toBe(7);
  });
});
