/** Oferta de um produto numa loja, como o catálogo a guarda (ADR-011). */
export type ShopOfferView = {
  productId: string;
  name: string;
  priceInCents: number;
  active: boolean;
};

/** Categoria do catálogo, como a loja a exibe (ADR-015). */
export type CatalogCategoryView = {
  id: string;
  title: string;
};

/** Oferta ativa da loja com os dados do produto para o catálogo (ADR-015). */
export type CatalogEntryView = {
  productId: string;
  name: string;
  category: CatalogCategoryView | null;
  dosage: string | null;
  containerType: string | null;
  priceInCents: number;
};

/** Porta de leitura do catálogo; o adapter Prisma vive em infrastructure. */
export abstract class ShopOfferCatalog {
  /** Ofertas da loja para os produtos pedidos; os sem oferta não aparecem. */
  abstract findOffers(
    shopId: number,
    productIds: string[],
  ): Promise<ShopOfferView[]>;

  /**
   * Até `limit` ofertas ativas da loja, por ordem da categoria (sem categoria
   * no fim) e depois por nome do produto.
   */
  abstract listActiveOffers(
    shopId: number,
    limit: number,
  ): Promise<CatalogEntryView[]>;
}
