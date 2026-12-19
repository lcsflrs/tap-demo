import type { ShopCatalogData } from "../api/shop-catalog.graphql";
import type { CatalogCategory, CatalogItem } from "../model/types";
import { formatCents } from "@/shared/lib/format";

/** Onde caem os produtos sem categoria (ou com uma que não veio na lista). */
export const OTHERS_CATEGORY: CatalogCategory = {
  id: "__outros",
  title: "Outros",
};

/**
 * Converte o `shopCatalog` do gateway no formato das telas, mantendo a ordem
 * do backend. Toda categoria com produto aparece; "Outros" entra por último.
 */
export function mapShopCatalog(catalog: ShopCatalogData["shopCatalog"]): {
  products: CatalogItem[];
  categories: CatalogCategory[];
} {
  const known = new Set(catalog.categories.map((category) => category.id));

  const products: CatalogItem[] = catalog.products.map((product) => ({
    id: product.productId,
    categoryId:
      product.categoryId && known.has(product.categoryId)
        ? product.categoryId
        : OTHERS_CATEGORY.id,
    name: product.name,
    dose: product.dosage ?? "",
    recipiente: product.containerType ?? "",
    valor: formatCents(product.priceInCents),
    price: product.priceInCents / 100,
  }));

  const used = new Set(products.map((product) => product.categoryId));
  const categories = catalog.categories
    .filter((category) => used.has(category.id))
    .map((category) => ({ id: category.id, title: category.title }));
  if (used.has(OTHERS_CATEGORY.id)) categories.push(OTHERS_CATEGORY);

  return { products, categories };
}
