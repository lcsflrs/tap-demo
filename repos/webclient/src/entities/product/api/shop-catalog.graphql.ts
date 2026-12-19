import { gql } from "@apollo/client";

/** Catálogo da loja no api-gateway, lido do inventory (ADR-015). */
export const SHOP_CATALOG = gql`
  query ShopCatalog($shopId: Int!) {
    shopCatalog(shopId: $shopId) {
      categories {
        id
        title
      }
      products {
        productId
        name
        categoryId
        dosage
        containerType
        priceInCents
      }
    }
  }
`;

export type ShopCatalogData = {
  shopCatalog: {
    categories: Array<{ id: string; title: string }>;
    products: Array<{
      productId: string;
      name: string;
      categoryId: string | null;
      dosage: string | null;
      containerType: string | null;
      priceInCents: number;
    }>;
  };
};
