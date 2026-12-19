import type { FichaCart } from "../model/types";

/**
 * Assinatura do carrinho: loja, parcelas e linhas ordenadas. Mesma assinatura
 * reaproveita a chave de idempotência (retry, duplo clique, ADR-016).
 */
export function cartSignature(cart: FichaCart): string {
  const lines = cart.lines
    .filter((line) => line.quantity > 0)
    .map((line) => `${line.productId}x${line.quantity}`)
    .sort();
  // Outro método é outra compra: com a mesma chave o backend devolveria 409.
  const method = cart.paymentMethod
    ? `|${cart.paymentMethod}${cart.cardId ? `:${cart.cardId}` : ""}`
    : "";
  return `${cart.shopId}|${cart.installments}|${lines.join(",")}${method}`;
}

/** Chave nova por tentativa; casa com `^[A-Za-z0-9_-]{8,128}$`. */
export function newAttemptKey(): string {
  const c = globalThis.crypto;
  if (typeof c?.randomUUID === "function") return c.randomUUID();
  // Fora de contexto seguro (http na rede local) não há randomUUID.
  const bytes = new Uint8Array(16);
  c.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
