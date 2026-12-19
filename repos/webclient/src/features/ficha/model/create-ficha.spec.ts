import { describe, expect, it, jest } from "bun:test";
import { makeFichaCreator, type CreateFichaVariables } from "./create-ficha";
import { createFichaStore, memoryStorage } from "./ficha.store";
import type { Ficha } from "./types";

const CART = {
  shopId: 1,
  installments: 1,
  lines: [{ productId: "demo-brahma-350", quantity: 2 }],
};

function ficha(id: string, status: Ficha["status"] = "AWAITING_REDEEM"): Ficha {
  return {
    id,
    code: "ABCD2345",
    shopId: 1,
    status,
    totalInCents: 1100,
    installments: 1,
    expiresAt: "2026-12-20T12:00:00.000Z",
    orderId: null,
    correlationId: null,
    paymentMethod: null,
    cardId: null,
    items: [],
  };
}

describe("makeFichaCreator (US-30b)", () => {
  it("duplo clique faz uma chamada só e devolve a mesma ficha", async () => {
    const store = createFichaStore(memoryStorage());
    let release!: (f: Ficha) => void;
    const mutate = jest.fn(
      () => new Promise<Ficha>((resolve) => (release = resolve)),
    );
    const create = makeFichaCreator({ mutate, store });
    const a = create(CART);
    const b = create(CART);
    release(ficha("f1"));
    expect(await a).toBe(await b);
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(store.getState().fichaId).toBe("f1");
  });

  it("retry depois de erro manda a mesma chave", async () => {
    const store = createFichaStore(memoryStorage());
    const keys: string[] = [];
    let calls = 0;
    const mutate = jest.fn(async (input: CreateFichaVariables) => {
      keys.push(input.idempotencyKey);
      calls += 1;
      if (calls === 1) throw new Error("Failed to fetch");
      return ficha("f1");
    });
    const create = makeFichaCreator({ mutate, store });
    await expect(create(CART)).rejects.toThrow("Failed to fetch");
    expect(store.getState().fichaId).toBeNull();
    await create(CART);
    expect(keys[0]).toBe(keys[1]);
    expect(mutate.mock.calls[0][0]).toMatchObject({
      shopId: 1,
      installments: 1,
      items: [{ productId: "demo-brahma-350", quantity: 2 }],
    });
  });

  it("carrinho diferente usa outra chave", async () => {
    const store = createFichaStore(memoryStorage());
    const keys: string[] = [];
    const mutate = jest.fn(async (input: CreateFichaVariables) => {
      keys.push(input.idempotencyKey);
      return ficha(`f${keys.length}`);
    });
    const create = makeFichaCreator({ mutate, store });
    await create(CART);
    await create({ ...CART, lines: [{ productId: "demo-brahma-350", quantity: 3 }] });
    expect(keys[0]).not.toBe(keys[1]);
    expect(store.getState().fichaId).toBe("f2");
  });

  it("chave cuja ficha já foi lida (mesmo carrinho de novo) gera ficha nova", async () => {
    const store = createFichaStore(memoryStorage());
    const keys: string[] = [];
    const mutate = jest.fn(async (input: CreateFichaVariables) => {
      keys.push(input.idempotencyKey);
      return keys.length === 1 ? ficha("old", "REDEEMED") : ficha("new");
    });
    const create = makeFichaCreator({ mutate, store });
    const result = await create(CART);
    expect(result.id).toBe("new");
    expect(keys[0]).not.toBe(keys[1]);
    expect(store.getState().fichaId).toBe("new");
  });

  it("ficha lida que ainda é a ativa volta ao acompanhamento, sem compra nova", async () => {
    const store = createFichaStore(memoryStorage());
    store.getState().setActiveFicha("old");
    const mutate = jest.fn(async () => ficha("old", "REDEEMED"));
    const create = makeFichaCreator({ mutate, store });
    const result = await create(CART);
    expect(result.id).toBe("old");
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(store.getState().fichaId).toBe("old");
  });

  it("chave que devolve ficha expirada é trocada e tenta uma vez", async () => {
    const store = createFichaStore(memoryStorage());
    const keys: string[] = [];
    const mutate = jest.fn(async (input: CreateFichaVariables) => {
      keys.push(input.idempotencyKey);
      return keys.length === 1 ? ficha("old", "EXPIRED") : ficha("new");
    });
    const create = makeFichaCreator({ mutate, store });
    const result = await create(CART);
    expect(result.id).toBe("new");
    expect(keys[0]).not.toBe(keys[1]);
    expect(store.getState().fichaId).toBe("new");
  });
});

describe("makeFichaCreator com método (US-32)", () => {
  it("manda o método e o cartão; sem método não manda os campos", async () => {
    const store = createFichaStore(memoryStorage());
    const mutate = jest.fn(async (input: CreateFichaVariables) =>
      ficha(input.idempotencyKey ? "f1" : "f0"),
    );
    const create = makeFichaCreator({ mutate, store });
    await create({ ...CART, paymentMethod: "CARD", cardId: "card-1" });
    expect(mutate.mock.calls[0][0]).toMatchObject({
      paymentMethod: "CARD",
      cardId: "card-1",
    });
    await create({ ...CART, installments: 2 });
    expect(mutate.mock.calls[1][0]).not.toHaveProperty("paymentMethod");
    expect(mutate.mock.calls[1][0]).not.toHaveProperty("cardId");
  });

  it("trocar saldo por cartão no mesmo carrinho usa outra chave", async () => {
    const store = createFichaStore(memoryStorage());
    const keys: string[] = [];
    const mutate = jest.fn(async (input: CreateFichaVariables) => {
      keys.push(input.idempotencyKey);
      return ficha(`f${keys.length}`);
    });
    const create = makeFichaCreator({ mutate, store });
    await create({ ...CART, paymentMethod: "BALANCE" });
    await create({ ...CART, paymentMethod: "CARD", cardId: "card-1" });
    expect(keys[0]).not.toBe(keys[1]);
  });
});
