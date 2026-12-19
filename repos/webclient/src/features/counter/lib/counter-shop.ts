/** Loja do balcão: chave própria, separada da loja do cliente. */
export const COUNTER_SHOP_KEY = "counter-shop-id";

/** Inteiro positivo, ou `null`. */
export function parseShopId(raw: string | null | undefined): number | null {
  if (raw == null) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export function readCounterShop(storage: Pick<Storage, "getItem">): number | null {
  return parseShopId(storage.getItem(COUNTER_SHOP_KEY));
}
