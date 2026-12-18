/** Oferta lida do catálogo do inventory (ADR-011). */
export type CatalogOffer = {
  productId: string;
  name: string;
  priceInCents: number;
  active: boolean;
};

/**
 * Porta do catálogo. Devolve só as ofertas que a loja tem para os produtos
 * pedidos. Lança `ServiceUnavailableException` quando o catálogo não responde.
 */
export abstract class ProductCatalog {
  abstract offersFor(
    shopId: number,
    productIds: string[],
  ): Promise<CatalogOffer[]>;
}
