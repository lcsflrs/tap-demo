import { describe, expect, it } from "bun:test";
import { cartSignature, newAttemptKey } from "./cart-signature";

describe("cartSignature (US-30b)", () => {
  it("não depende da ordem das linhas e ignora quantidade zero", () => {
    const a = cartSignature({
      shopId: 1,
      installments: 1,
      lines: [
        { productId: "b", quantity: 2 },
        { productId: "a", quantity: 1 },
      ],
    });
    const b = cartSignature({
      shopId: 1,
      installments: 1,
      lines: [
        { productId: "a", quantity: 1 },
        { productId: "c", quantity: 0 },
        { productId: "b", quantity: 2 },
      ],
    });
    expect(a).toBe(b);
  });

  it("loja, parcelas ou quantidade diferentes mudam a assinatura", () => {
    const base = { shopId: 1, installments: 1, lines: [{ productId: "a", quantity: 1 }] };
    const sig = cartSignature(base);
    expect(cartSignature({ ...base, shopId: 2 })).not.toBe(sig);
    expect(cartSignature({ ...base, installments: 2 })).not.toBe(sig);
    expect(
      cartSignature({ ...base, lines: [{ productId: "a", quantity: 2 }] }),
    ).not.toBe(sig);
  });

  it("a chave casa com o padrão do backend e muda a cada tentativa", () => {
    const key = newAttemptKey();
    expect(key).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
    expect(newAttemptKey()).not.toBe(key);
  });
});

describe("cartSignature com método (US-32)", () => {
  const base = {
    shopId: 1,
    installments: 1,
    lines: [{ productId: "a", quantity: 1 }],
  };

  it("saldo, cartão e outro cartão são compras diferentes", () => {
    const balance = cartSignature({ ...base, paymentMethod: "BALANCE" });
    const card1 = cartSignature({ ...base, paymentMethod: "CARD", cardId: "c1" });
    const card2 = cartSignature({ ...base, paymentMethod: "CARD", cardId: "c2" });
    expect(new Set([balance, card1, card2, cartSignature(base)]).size).toBe(4);
  });
});
