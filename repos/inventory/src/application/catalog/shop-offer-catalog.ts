/** Oferta de um produto numa loja, como o catálogo a guarda (ADR-011). */
export type ShopOfferView = {
  productId: string;
  name: string;
  priceInCents: number;
  active: boolean;
};

/** Porta de leitura do catálogo; o adapter Prisma vive em infrastructure. */
export abstract class ShopOfferCatalog {
  /** Ofertas da loja para os produtos pedidos; os sem oferta não aparecem. */
  abstract findOffers(
    shopId: number,
    productIds: string[],
  ): Promise<ShopOfferView[]>;
}
