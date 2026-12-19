import { describe, expect, it } from "bun:test";
import { catalogViewState } from "./catalog-view-state";

describe("catalogViewState (US-30a)", () => {
  it("carregando sem produtos mostra o spinner", () => {
    expect(
      catalogViewState({ loading: true, error: null, productCount: 0 }),
    ).toBe("loading");
  });

  it("erro tem prioridade sobre lista vazia", () => {
    expect(
      catalogViewState({ loading: false, error: "falhou", productCount: 0 }),
    ).toBe("error");
  });

  it("loja sem ofertas mostra o aviso de vazio", () => {
    expect(
      catalogViewState({ loading: false, error: null, productCount: 0 }),
    ).toBe("empty");
  });

  it("com produtos mostra o catálogo", () => {
    expect(
      catalogViewState({ loading: false, error: null, productCount: 3 }),
    ).toBe("ready");
  });
});
