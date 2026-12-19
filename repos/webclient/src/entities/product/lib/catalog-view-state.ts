export type CatalogViewState = "loading" | "error" | "empty" | "ready";

/** O que a página do catálogo mostra, a partir do estado da store. */
export function catalogViewState(input: {
  loading: boolean;
  error: string | null;
  productCount: number;
}): CatalogViewState {
  if (input.loading && input.productCount === 0) return "loading";
  if (input.error) return "error";
  if (input.productCount === 0) return "empty";
  return "ready";
}
