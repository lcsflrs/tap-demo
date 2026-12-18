import { BadRequestException } from '@nestjs/common';
import { IQuery, IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { ShopOfferCatalog } from '../shop-offer-catalog';
import type { ShopOfferView } from '../shop-offer-catalog';

/** Mesmo teto de itens do order (ORDER_MAX_ITEMS) com folga: só freia abuso. */
// Espelhado em CATALOG_MAX_PRODUCT_IDS (repos/order/.../order-lines.ts): mude os dois juntos.
export const MAX_PRODUCT_IDS = 200;

export class ShopOffersQuery implements IQuery {
  constructor(
    public readonly shopId: number,
    public readonly productIds: string[],
  ) {}
}

/**
 * Leitura do catálogo para o createOrder do order (ADR-011). Devolve só o
 * que existe; decidir se o pedido é válido é do order.
 */
@QueryHandler(ShopOffersQuery)
export class ShopOffersHandler implements IQueryHandler<
  ShopOffersQuery,
  ShopOfferView[]
> {
  constructor(private readonly catalog: ShopOfferCatalog) {}

  async execute(query: ShopOffersQuery): Promise<ShopOfferView[]> {
    if (!Number.isInteger(query.shopId) || query.shopId <= 0) {
      throw new BadRequestException('shopId must be a positive integer');
    }
    const productIds = [...new Set(query.productIds ?? [])].filter(
      (id) => typeof id === 'string' && id.trim() !== '',
    );
    if (productIds.length > MAX_PRODUCT_IDS) {
      throw new BadRequestException(
        `at most ${MAX_PRODUCT_IDS} productIds per query`,
      );
    }
    if (productIds.length === 0) return [];
    return this.catalog.findOffers(query.shopId, productIds);
  }
}
