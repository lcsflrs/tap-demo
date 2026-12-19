import { describe, expect, it } from "bun:test";
import { isSagaTimeout, purchaseStateOf } from "./purchase-state";

const order = (
  status: "PROCESSING" | "COMPLETED" | "FAILED",
  failurePhase: "INVENTORY" | "PAYMENT" | null = null,
  failureReason: string | null = null,
) => ({ status, failurePhase, failureReason });

describe("purchaseStateOf (US-30b)", () => {
  it("ficha aguardando leitura e expirada", () => {
    expect(purchaseStateOf({ fichaStatus: "AWAITING_REDEEM", order: null }).kind).toBe(
      "awaiting-redeem",
    );
    const expired = purchaseStateOf({ fichaStatus: "EXPIRED", order: null });
    expect(expired.kind).toBe("expired");
    expect(expired.terminal).toBe(true);
  });

  it("lida e sem pedido carregado, ou PROCESSING, é processando; lento vira slow", () => {
    expect(purchaseStateOf({ fichaStatus: "REDEEMED", order: null }).kind).toBe(
      "processing",
    );
    expect(
      purchaseStateOf({ fichaStatus: "REDEEMED", order: order("PROCESSING") }).kind,
    ).toBe("processing");
    const slow = purchaseStateOf({
      fichaStatus: "REDEEMED",
      order: order("PROCESSING"),
      slow: true,
    });
    expect(slow.kind).toBe("slow");
    expect(slow.terminal).toBe(false);
  });

  it("COMPLETED conclui", () => {
    const done = purchaseStateOf({ fichaStatus: "REDEEMED", order: order("COMPLETED") });
    expect(done.kind).toBe("completed");
    expect(done.terminal).toBe(true);
  });

  it("falha de estoque e de pagamento têm mensagens próprias, com o motivo como detalhe", () => {
    const stock = purchaseStateOf({
      fichaStatus: "REDEEMED",
      order: order("FAILED", "INVENTORY", "Out of stock: Brahma"),
    });
    expect(stock.kind).toBe("failed");
    expect(stock.message).toContain("Sem estoque");
    expect(stock.detail).toBe("Out of stock: Brahma");

    const payment = purchaseStateOf({
      fichaStatus: "REDEEMED",
      order: order("FAILED", "PAYMENT", "Payment declined"),
    });
    expect(payment.message).toContain("Pagamento recusado");
    expect(payment.message).toContain("voltaram ao estoque");
  });

  it("recusas do método escolhido explicam o motivo (US-32)", () => {
    const failed = (reason: string) =>
      purchaseStateOf({
        fichaStatus: "REDEEMED",
        order: order("FAILED", "PAYMENT", reason),
      });
    expect(failed("Insufficient balance").message).toContain("Saldo insuficiente");
    expect(failed("Card not found").message).toContain("Cartão não encontrado");
    expect(failed("Card blocked").message).toContain("Cartão bloqueado");
    expect(failed("Card not authenticated").message).toContain(
      "Cartão não autenticado",
    );
    expect(failed("Stale payment request").message).toContain("demorou");
    expect(failed("").message).toBe(
      "Pagamento recusado. Os itens voltaram ao estoque.",
    );
    expect(failed("constructor").message).toBe(
      "Pagamento recusado. Os itens voltaram ao estoque.",
    );
    for (const reason of [
      "Insufficient balance",
      "Card not found",
      "Stale payment request",
    ]) {
      expect(failed(reason).message).toContain("voltaram ao estoque");
      expect(failed(reason).detail).toBe(reason);
    }
  });

  it("timeout da saga não afirma falta de estoque nem estoque liberado", () => {
    for (const [phase, reason] of [
      ["INVENTORY", "Saga timeout em AWAITING_INVENTORY_RESULT: o inventory não respondeu"],
      ["PAYMENT", "Saga timeout em AWAITING_RELEASE: liberação de estoque não confirmada (x)"],
    ] as const) {
      const state = purchaseStateOf({
        fichaStatus: "REDEEMED",
        order: order("FAILED", phase, reason),
      });
      expect(state.kind).toBe("failed");
      expect(state.message).not.toContain("estoque");
      expect(state.message).toContain("Procure o balcão");
    }
    expect(
      purchaseStateOf({ fichaStatus: "REDEEMED", order: order("FAILED") }).message,
    ).toContain("Procure o balcão");
  });

  it("isSagaTimeout reconhece só o prefixo", () => {
    expect(isSagaTimeout("Saga timeout em X")).toBe(true);
    expect(isSagaTimeout("Out of stock: Saga timeout")).toBe(false);
    expect(isSagaTimeout(null)).toBe(false);
  });
});
