/**
 * Arredonda fração de centavo para cima (juros e parcelas). O `toFixed`
 * tira o ruído de ponto flutuante antes do `ceil`: sem ele, 1.1 vira 1,11.
 */
export function getMoneyFormatted(money: number, currency = "BRL"): string {
  const rounded = Math.ceil(Number((money * 100).toFixed(6))) / 100;
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency,
  }).format(rounded);
}

/** Valor em centavos inteiros, exato (sem o `ceil` de `getMoneyFormatted`). */
export function formatCents(cents: number): string {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(cents / 100);
}
