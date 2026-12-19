export type CatalogCategoryId = string;

export type CatalogCategory = {
  id: CatalogCategoryId;
  title: string;
};

export type CatalogItem = {
  /** Id do produto no catálogo do inventory (ADR-015). */
  id: string;
  categoryId: CatalogCategoryId;
  name: string;
  dose: string;
  recipiente: string;
  valor: string;
  /** Preço em reais (número) — útil para create-order / checkout. */
  price?: number;
};
