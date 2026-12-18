import { describe, expect, it, jest } from 'bun:test';
import { BadRequestException } from '@nestjs/common';
import type { ShopOfferCatalog } from '../shop-offer-catalog';
import {
  MAX_PRODUCT_IDS,
  ShopOffersHandler,
  ShopOffersQuery,
} from './shop-offers.handler';

function setup() {
  const catalog = {
    findOffers: jest.fn(async () => [
      { productId: 'p1', name: 'P1', priceInCents: 500, active: true },
    ]),
  };
  return {
    handler: new ShopOffersHandler(catalog as unknown as ShopOfferCatalog),
    catalog,
  };
}

describe('ShopOffersHandler (US-22)', () => {
  it('consulta a loja com os ids distintos e não vazios', async () => {
    const { handler, catalog } = setup();
    const result = await handler.execute(
      new ShopOffersQuery(1, ['p1', 'p1', '', ' ', 'p2']),
    );
    expect(result).toHaveLength(1);
    expect(catalog.findOffers).toHaveBeenCalledWith(1, ['p1', 'p2']);
  });

  it('sem ids devolve vazio sem consultar', async () => {
    const { handler, catalog } = setup();
    expect(await handler.execute(new ShopOffersQuery(1, []))).toEqual([]);
    expect(catalog.findOffers).not.toHaveBeenCalled();
  });

  it.each([0, -1, 1.5])('recusa shopId %p', async (shopId) => {
    const { handler } = setup();
    await expect(
      handler.execute(new ShopOffersQuery(shopId, ['p1'])),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('recusa mais ids do que o teto', async () => {
    const { handler, catalog } = setup();
    const ids = Array.from({ length: MAX_PRODUCT_IDS + 1 }, (_, i) => `p${i}`);
    await expect(
      handler.execute(new ShopOffersQuery(1, ids)),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(catalog.findOffers).not.toHaveBeenCalled();
  });
});
