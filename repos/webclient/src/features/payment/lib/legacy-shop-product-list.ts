/** Mensagem ao cliente enquanto o checkout pela saga não chega (US-30b). */
export const LEGACY_CHECKOUT_UNAVAILABLE =
  "A geração de ficha está temporariamente indisponível para estes produtos.";

/**
 * Lista do `create-order` legado, que só conhece ids numéricos. Com o
 * catálogo do inventory (ids como `demo-brahma-350`, ADR-015), devolve null
 * em vez de mandar `NaN` ao legado.
 */
export function toLegacyShopProductList(
  lines: ReadonlyArray<{ productId: string; quantity: number }>,
): Array<{ shopProductId: number; quantity: number }> | null {
  if (!lines.every((line) => /^[1-9]\d*$/.test(line.productId))) return null;
  return lines.map((line) => ({
    shopProductId: Number(line.productId),
    quantity: line.quantity,
  }));
}
