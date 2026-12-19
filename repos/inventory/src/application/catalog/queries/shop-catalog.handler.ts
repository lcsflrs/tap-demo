import { BadRequestException, Logger } from '@nestjs/common';
import { IQuery, IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { ShopOfferCatalog } from '../shop-offer-catalog';
import type { CatalogCategoryView } from '../shop-offer-catalog';

/** Teto de itens do catálogo de uma loja: sem paginação, só freia abuso. */
export const MAX_CATALOG_ITEMS = 500;

export class ShopCatalogQuery implements IQuery {
  constructor(public readonly shopId: number) {}
}

export type ShopCatalogItemView = {
  productId: string;
  name: string;
  categoryId: string | null;
  dosage: string | null;
  containerType: string | null;
  priceInCents: number;
};

export type ShopCatalogView = {
  categories: CatalogCategoryView[];
  items: ShopCatalogItemView[];
};

/**
 * Catálogo da loja para o webclient, via api-gateway (ADR-015): ofertas
 * ativas na ordem de exibição e só as categorias que elas usam.
 */
@QueryHandler(ShopCatalogQuery)
export class ShopCatalogHandler implements IQueryHandler<
  ShopCatalogQuery,
  ShopCatalogView
> {
  private readonly logger = new Logger(ShopCatalogHandler.name);

  constructor(private readonly catalog: ShopOfferCatalog) {}

  async execute(query: ShopCatalogQuery): Promise<ShopCatalogView> {
    if (!Number.isInteger(query.shopId) || query.shopId <= 0) {
      throw new BadRequestException('shopId must be a positive integer');
    }
    let entries = await this.catalog.listActiveOffers(
      query.shopId,
      MAX_CATALOG_ITEMS + 1,
    );
    if (entries.length > MAX_CATALOG_ITEMS) {
      this.logger.warn(
        `shop ${query.shopId} has more than ${MAX_CATALOG_ITEMS} active offers; catalog truncated`,
      );
      entries = entries.slice(0, MAX_CATALOG_ITEMS);
    }

    const categories: CatalogCategoryView[] = [];
    const seen = new Set<string>();
    for (const entry of entries) {
      if (entry.category && !seen.has(entry.category.id)) {
        seen.add(entry.category.id);
        categories.push({ id: entry.category.id, title: entry.category.title });
      }
    }

    return {
      categories,
      items: entries.map((entry) => ({
        productId: entry.productId,
        name: entry.name,
        categoryId: entry.category?.id ?? null,
        dosage: entry.dosage,
        containerType: entry.containerType,
        priceInCents: entry.priceInCents,
      })),
    };
  }
}
