import { describe, expect, it } from "bun:test";
import { COUNTER_SHOP_KEY, parseShopId, readCounterShop } from "./counter-shop";

describe("loja do balcão (US-30b)", () => {
  it("aceita só inteiro positivo", () => {
    expect(parseShopId(" 12 ")).toBe(12);
    for (const raw of ["0", "-1", "1.5", "abc", "", null, undefined]) {
      expect(parseShopId(raw)).toBeNull();
    }
  });

  it("lê da chave própria do balcão", () => {
    const storage = {
      getItem: (key: string) => (key === COUNTER_SHOP_KEY ? "3" : "9"),
    };
    expect(readCounterShop(storage)).toBe(3);
  });
});
