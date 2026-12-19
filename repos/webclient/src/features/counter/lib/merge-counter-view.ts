import type { CounterFicha } from "@/features/ficha/model/types";

/**
 * `counterFicha` sempre diz `alreadyRedeemed`; quem sabe se esta foi a
 * primeira leitura é a resposta do `redeemFicha` (U30b-16).
 */
export function mergeCounterView(
  prev: CounterFicha | null,
  next: CounterFicha,
): CounterFicha {
  return prev ? { ...next, alreadyRedeemed: prev.alreadyRedeemed } : next;
}
