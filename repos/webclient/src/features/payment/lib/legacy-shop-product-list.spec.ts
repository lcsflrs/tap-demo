import { describe, expect, it } from "bun:test";
import { toLegacyShopProductList } from "./legacy-shop-product-list";

describe("toLegacyShopProductList (US-30a)", () => {
  it("ids numéricos do legado viram a lista do create-order", () => {
    expect(
      toLegacyShopProductList([
        { productId: "12", quantity: 2 },
        { productId: "7", quantity: 1 },
      ]),
    ).toEqual([
      { shopProductId: 12, quantity: 2 },
      { shopProductId: 7, quantity: 1 },
    ]);
  });

  it("um id do catálogo do inventory bloqueia o create-order legado", () => {
    expect(
      toLegacyShopProductList([
        { productId: "12", quantity: 2 },
        { productId: "demo-brahma-350", quantity: 1 },
      ]),
    ).toBeNull();
  });

  it.each(["", "1.5", "-3", "0x10", " 4"])("recusa o id %p", (productId) => {
    expect(toLegacyShopProductList([{ productId, quantity: 1 }])).toBeNull();
  });
});
