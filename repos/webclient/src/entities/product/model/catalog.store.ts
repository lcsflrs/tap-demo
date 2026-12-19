import { create } from "zustand";
import type { ApolloClient } from "@apollo/client";
import type { CatalogCategory, CatalogCategoryId, CatalogItem } from "./types";
import {
  SHOP_CATALOG,
  type ShopCatalogData,
} from "../api/shop-catalog.graphql";
import { mapShopCatalog } from "../lib/map-shop-catalog";

type CatalogState = {
  products: CatalogItem[];
  categories: CatalogCategory[];
  loading: boolean;
  error: string | null;
  getById: (id: string) => CatalogItem | undefined;
  getByCategory: (categoryId: CatalogCategoryId) => CatalogItem[];
  loadShopCatalog: (client: ApolloClient, shopId: string) => Promise<void>;
};

export const CATALOG_LOAD_ERROR =
  "Não foi possível carregar o catálogo da loja.";

/** Só a última carga vale: trocar de loja no meio descarta a anterior. */
let latestRequest = 0;

export const useCatalogStore = create<CatalogState>((set, get) => ({
  products: [],
  categories: [],
  // Nada carregado ainda: a página mostra o spinner até a primeira carga.
  loading: true,
  error: null,

  getById: (id) => get().products.find((product) => product.id === id),
  getByCategory: (categoryId) =>
    get().products.filter((product) => product.categoryId === categoryId),

  loadShopCatalog: async (client, shopId) => {
    const request = ++latestRequest;
    // Nunca mostrar produtos de outra loja enquanto carrega ou depois de erro.
    set({ products: [], categories: [], loading: true, error: null });

    const id = Number(shopId);
    if (!Number.isInteger(id) || id <= 0) {
      set({ loading: false, error: "Loja inválida." });
      return;
    }

    try {
      const result = await client.query<ShopCatalogData>({
        query: SHOP_CATALOG,
        variables: { shopId: id },
      });
      if (request !== latestRequest) return;
      if (!result.data) throw new Error("shopCatalog sem dados");
      set({ ...mapShopCatalog(result.data.shopCatalog), loading: false });
    } catch (error) {
      if (request !== latestRequest) return;
      console.error(error);
      set({ loading: false, error: CATALOG_LOAD_ERROR });
    }
  },
}));
