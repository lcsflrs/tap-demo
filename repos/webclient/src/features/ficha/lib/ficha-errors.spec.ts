import { describe, expect, it } from "bun:test";
import {
  counterErrorMessage,
  createFichaErrorMessage,
  fichaErrorKind,
  isTransient,
} from "./ficha-errors";

const gql = (extensions: Record<string, unknown>) => ({
  errors: [{ message: "x", extensions }],
});

describe("fichaErrorKind (US-30b)", () => {
  it("usa o extensions.code estável da ficha e dos guards", () => {
    for (const code of [
      "FICHA_NOT_FOUND",
      "FICHA_EXPIRED",
      "FICHA_WRONG_SHOP",
      "FICHA_NOT_REDEEMED",
      "FORBIDDEN",
      "UNAUTHENTICATED",
      "BAD_REQUEST",
    ]) {
      expect(fichaErrorKind(gql({ code }))).toBe(code as never);
    }
  });

  it("cai no status HTTP quando o código é genérico", () => {
    expect(
      fichaErrorKind(gql({ code: "INTERNAL_SERVER_ERROR", originalError: { statusCode: 409 } })),
    ).toBe("CONFLICT");
    expect(fichaErrorKind(gql({ code: "INTERNAL_SERVER_ERROR", status: 503 }))).toBe(
      "UNAVAILABLE",
    );
    expect(fichaErrorKind(gql({ code: "INTERNAL_SERVER_ERROR" }))).toBe("UNKNOWN");
  });

  it("erro de rede, sem errors, é indisponível e transitório", () => {
    const kind = fichaErrorKind(new Error("Failed to fetch"));
    expect(kind).toBe("UNAVAILABLE");
    expect(isTransient(kind)).toBe(true);
    expect(isTransient("FICHA_NOT_FOUND")).toBe(false);
  });

  it("mensagens em pt-BR para o checkout e para o balcão", () => {
    expect(createFichaErrorMessage("BAD_REQUEST")).toContain("Revise o carrinho");
    expect(counterErrorMessage("FICHA_WRONG_SHOP")).toContain("outra loja");
    expect(counterErrorMessage("FICHA_EXPIRED")).toContain("Não entregue");
  });
});
