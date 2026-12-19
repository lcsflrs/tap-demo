import { describe, expect, it } from "bun:test";
import {
  projectedBalance,
  shownCard,
  shownPaymentMethod,
} from "./shown-payment-method";

describe("shownPaymentMethod (US-32)", () => {
  it("o método da ficha vence a preferência da wallet", () => {
    expect(shownPaymentMethod("BALANCE", "card")).toBe("balance");
    expect(shownPaymentMethod("CARD", "balance")).toBe("card");
  });

  it("ficha sem método usa a preferência, e cartão sem nenhuma", () => {
    expect(shownPaymentMethod(null, "balance")).toBe("balance");
    expect(shownPaymentMethod(undefined, null)).toBe("card");
  });
});

describe("shownCard (US-32)", () => {
  const cards = [{ id: "c1" }, { id: "c2" }];

  it("mostra o cartão congelado na ficha, não o atual da wallet", () => {
    expect(shownCard(cards, "c2", cards[0])).toBe(cards[1]);
  });

  it("ficha antiga sem cartão cai no cartão atual", () => {
    expect(shownCard(cards, null, cards[0])).toBe(cards[0]);
  });

  it("cartão da ficha fora da lista não mostra o final de outro", () => {
    expect(shownCard(cards, "removido", cards[0])).toBeNull();
  });
});

describe("projectedBalance (US-32)", () => {
  it("projeta o saldo só enquanto a ficha espera a leitura", () => {
    expect(projectedBalance(2000, 1500, "AWAITING_REDEEM")).toBe(500);
  });

  it("depois da leitura o saldo já é real: não desconta de novo", () => {
    expect(projectedBalance(500, 1500, "REDEEMED")).toBeNull();
    expect(projectedBalance(500, 1500, "EXPIRED")).toBeNull();
    expect(projectedBalance(null, 1500, "AWAITING_REDEEM")).toBeNull();
  });
});
