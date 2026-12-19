import { describe, expect, it } from "bun:test";
import type { ShopCatalogData } from "../api/shop-catalog.graphql";
import { parseBrlToCents } from "@/features/cart/lib/money";
import { OTHERS_CATEGORY, mapShopCatalog } from "./map-shop-catalog";

type Catalog = ShopCatalogData["shopCatalog"];

const product = (
  productId: string,
  categoryId: string | null,
  priceInCents = 550,
): Catalog["products"][number] => ({
  productId,
  name: productId.toUpperCase(),
  categoryId,
  dosage: "350 ml",
  containerType: "Lata",
  priceInCents,
});

describe("mapShopCatalog (US-30a)", () => {
  it("usa o id do catálogo, formata o preço e mantém a ordem", () => {
    const catalog: Catalog = {
      categories: [{ id: "cervejas", title: "Cervejas" }],
      products: [product("demo-brahma-350", "cervejas", 550)],
    };

    const result = mapShopCatalog(catalog);

    expect(result.categories).toEqual([{ id: "cervejas", title: "Cervejas" }]);
    expect(result.products).toHaveLength(1);
    const [item] = result.products;
    expect(item.id).toBe("demo-brahma-350");
    expect(item.categoryId).toBe("cervejas");
    expect(item.name).toBe("DEMO-BRAHMA-350");
    expect(item.dose).toBe("350 ml");
    expect(item.recipiente).toBe("Lata");
    expect(item.price).toBe(5.5);
    expect(item.valor.replace(/\s/g, " ")).toBe("R$ 5,50");
  });

  it("produto sem categoria vai para Outros, que entra por último", () => {
    const catalog: Catalog = {
      categories: [{ id: "gelo", title: "Gelo" }],
      products: [product("a", null), product("b", "gelo")],
    };

    const result = mapShopCatalog(catalog);

    expect(result.categories).toEqual([
      { id: "gelo", title: "Gelo" },
      OTHERS_CATEGORY,
    ]);
    expect(result.products.map((p) => [p.id, p.categoryId])).toEqual([
      ["a", OTHERS_CATEGORY.id],
      ["b", "gelo"],
    ]);
  });

  it("produto cuja categoria não veio na lista também vai para Outros", () => {
    const result = mapShopCatalog({
      categories: [],
      products: [product("a", "sumiu")],
    });
    expect(result.categories).toEqual([OTHERS_CATEGORY]);
    expect(result.products[0].categoryId).toBe(OTHERS_CATEGORY.id);
  });

  it("dose e recipiente nulos viram texto vazio", () => {
    const result = mapShopCatalog({
      categories: [],
      products: [
        { ...product("a", null), dosage: null, containerType: null },
      ],
    });
    expect(result.products[0].dose).toBe("");
    expect(result.products[0].recipiente).toBe("");
  });

  it("catálogo vazio não cria categoria", () => {
    expect(mapShopCatalog({ categories: [], products: [] })).toEqual({
      categories: [],
      products: [],
    });
  });

  it("o preço exibido é exatamente o do backend (sem arredondar centavo)", () => {
    for (let cents = 1; cents <= 20000; cents += 1) {
      const [item] = mapShopCatalog({
        categories: [],
        products: [product("p", null, cents)],
      }).products;
      if (parseBrlToCents(item.valor) !== cents) {
        throw new Error(`${cents} centavos exibidos como ${item.valor}`);
      }
    }
    const [r110] = mapShopCatalog({
      categories: [],
      products: [product("p", null, 110)],
    }).products;
    expect(r110.valor.replace(/\s/g, " ")).toBe("R$ 1,10");
  });
});
