import { describe, expect, it } from "bun:test";
import {
  createFichaStore,
  FICHA_STORAGE_KEY,
  KEY_TTL_MS,
  memoryStorage,
} from "./ficha.store";

describe("ficha.store (US-30b)", () => {
  it("mesma assinatura reaproveita a chave; carrinho diferente troca", () => {
    const store = createFichaStore(memoryStorage());
    const key = store.getState().keyFor("1|1|ax1", 0);
    expect(store.getState().keyFor("1|1|ax1", 1_000)).toBe(key);
    expect(store.getState().keyFor("1|1|ax2", 2_000)).not.toBe(key);
  });

  it("chave mais velha que 24 h é trocada", () => {
    const store = createFichaStore(memoryStorage());
    const key = store.getState().keyFor("s", 0);
    expect(store.getState().keyFor("s", KEY_TTL_MS)).not.toBe(key);
  });

  it("forgetKey troca a chave e mantém a ficha; dismiss limpa tudo", () => {
    const store = createFichaStore(memoryStorage());
    const key = store.getState().keyFor("s", 0);
    store.getState().setActiveFicha("f1");
    store.getState().forgetKey();
    expect(store.getState().fichaId).toBe("f1");
    expect(store.getState().keyFor("s", 1)).not.toBe(key);
    store.getState().dismiss();
    expect(store.getState().fichaId).toBeNull();
    expect(store.getState().key).toBeNull();
  });

  it("persiste só id e tentativa, e sobrevive a um novo store (refresh)", () => {
    const storage = memoryStorage();
    const first = createFichaStore(storage);
    const key = first.getState().keyFor("s", 0);
    first.getState().setActiveFicha("f1");
    const raw = JSON.parse(String(storage.getItem(FICHA_STORAGE_KEY)));
    expect(Object.keys(raw.state).sort()).toEqual([
      "fichaId",
      "key",
      "keyCreatedAt",
      "signature",
    ]);
    const again = createFichaStore(storage);
    expect(again.getState().fichaId).toBe("f1");
    expect(again.getState().keyFor("s", 1)).toBe(key);
  });
});
