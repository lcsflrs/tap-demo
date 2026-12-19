import type { FichaStatus, PaymentMethod } from "@/features/ficha/model/types";

/**
 * O que o checkout mostra: o método congelado na ficha (ADR-017). Ficha
 * gerada antes da US-32 não tem método: cai na preferência da wallet.
 */
export function shownPaymentMethod(
  fichaMethod: PaymentMethod | null | undefined,
  walletDefault: "card" | "balance" | null,
): "balance" | "card" {
  if (fichaMethod === "BALANCE") return "balance";
  if (fichaMethod === "CARD") return "card";
  return walletDefault === "balance" ? "balance" : "card";
}

/**
 * O cartão que o checkout mostra: o congelado na ficha, que é o que o
 * payment cobra. Sem ele (ficha antiga) fica o atual; cartão removido não mostra o de outro.
 */
export function shownCard<C extends { id: string }>(
  cards: readonly C[],
  fichaCardId: string | null | undefined,
  current: C | null,
): C | null {
  if (!fichaCardId) return current;
  return cards.find((c) => c.id === fichaCardId) ?? null;
}

/**
 * "Saldo após leitura": só antes da leitura. Depois dela o payment já pode
 * ter debitado (ADR-017) e descontar de novo mostraria saldo errado.
 */
export function projectedBalance(
  balanceInCents: number | null,
  totalInCents: number,
  fichaStatus: FichaStatus,
): number | null {
  if (balanceInCents === null || fichaStatus !== "AWAITING_REDEEM") return null;
  return balanceInCents - totalInCents;
}
