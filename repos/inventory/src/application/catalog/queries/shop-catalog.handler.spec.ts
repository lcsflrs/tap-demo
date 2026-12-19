import { describe, expect, it, jest } from 'bun:test';
import { BadRequestException } from '@nestjs/common';
import type { CatalogEntryView, ShopOfferCatalog } from '../shop-offer-catalog';
import {
  MAX_CATALOG_ITEMS,
  ShopCatalogHandler,
  ShopCatalogQuery,
} from './shop-catalog.handler';

const cervejas = { id: 'cervejas', title: 'Cervejas' };
const gelo = { id: 'gelo', title: 'Gelo para Drink' };

function entry(
  productId: string,
  category: CatalogEntryView['category'],
): CatalogEntryView {
  return {
    productId,
    name: productId.toUpperCase(),
    category,
    dosage: '350 ml',
    containerType: null,
    priceInCents: 500,
  };
}

function setup(entries: CatalogEntryView[]) {
  const catalog = {
    listActiveOffers: jest.fn(async (_shopId: number, limit: number) =>
      entries.slice(0, limit),
    ),
  };
  return {
    handler: new ShopCatalogHandler(catalog as unknown as ShopOfferCatalog),
    catalog,
  };
}

describe('ShopCatalogHandler (US-30a)', () => {
  it('devolve os itens na ordem do catálogo e as categorias usadas, sem repetir', async () => {
    const { handler, catalog } = setup([
      entry('a', cervejas),
      entry('b', cervejas),
      entry('c', gelo),
      entry('d', null),
    ]);

    const result = await handler.execute(new ShopCatalogQuery(1));

    expect(catalog.listActiveOffers).toHaveBeenCalledWith(
      1,
      MAX_CATALOG_ITEMS + 1,
    );
    expect(result.categories).toEqual([cervejas, gelo]);
    expect(result.items.map((i) => [i.productId, i.categoryId])).toEqual([
      ['a', 'cervejas'],
      ['b', 'cervejas'],
      ['c', 'gelo'],
      ['d', null],
    ]);
    expect(result.items[0]).toEqual({
      productId: 'a',
      name: 'A',
      categoryId: 'cervejas',
      dosage: '350 ml',
      containerType: null,
      priceInCents: 500,
    });
  });

  it('loja sem ofertas devolve catálogo vazio', async () => {
    const { handler } = setup([]);
    expect(await handler.execute(new ShopCatalogQuery(2))).toEqual({
      categories: [],
      items: [],
    });
  });

  it('corta no teto quando a loja tem mais ofertas', async () => {
    const entries = Array.from({ length: MAX_CATALOG_ITEMS + 1 }, (_, i) =>
      entry(`p${i}`, cervejas),
    );
    const { handler } = setup(entries);
    const result = await handler.execute(new ShopCatalogQuery(1));
    expect(result.items).toHaveLength(MAX_CATALOG_ITEMS);
    expect(result.items.at(-1)?.productId).toBe(`p${MAX_CATALOG_ITEMS - 1}`);
  });

  it.each([0, -1, 1.5, Number.NaN])('recusa shopId %p', async (shopId) => {
    const { handler, catalog } = setup([]);
    await expect(
      handler.execute(new ShopCatalogQuery(shopId)),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(catalog.listActiveOffers).not.toHaveBeenCalled();
  });
});
