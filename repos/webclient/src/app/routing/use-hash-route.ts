import { useEffect, useState } from "react";

export const ROUTES = {
  cadastrar: "#/cadastrar",
  monitor: "#/monitor",
  balcao: "#/balcao",
  checkout: "#/store/checkout",
  catalog: (id: string) => `#/catalog/${encodeURIComponent(id)}`,
} as const;

export type RouteId =
  | "cadastrar"
  | "monitor"
  | "balcao"
  | "catalog"
  | "checkout";

export type AppRoute =
  | { id: "cadastrar" }
  | { id: "monitor" }
  | { id: "balcao" }
  | { id: "checkout" }
  | { id: "catalog"; catalogId: string; search: URLSearchParams };

const DEFAULT_ROUTE: AppRoute = { id: "cadastrar" };

const CATALOG_HASH = /^#\/catalog\/([^/?]+)(?:\?(.*))?$/;

function parseHashSearch(raw: string | undefined): URLSearchParams {
  return new URLSearchParams(raw ?? "");
}

/** Rota de um hash; pura, para quem decide fora do React. */
export function routeOf(hash: string): AppRoute {
  if (hash === ROUTES.cadastrar || hash.startsWith("#/cadastrar?")) {
    return { id: "cadastrar" };
  }
  if (hash === ROUTES.monitor || hash.startsWith("#/monitor?")) {
    return { id: "monitor" };
  }
  if (hash === ROUTES.balcao || hash.startsWith("#/balcao?")) {
    return { id: "balcao" };
  }
  if (hash === ROUTES.checkout || hash.startsWith("#/store/checkout")) {
    return { id: "checkout" };
  }

  const catalogMatch = CATALOG_HASH.exec(hash);
  if (catalogMatch?.[1]) {
    return {
      id: "catalog",
      catalogId: decodeURIComponent(catalogMatch[1]),
      search: parseHashSearch(catalogMatch[2]),
    };
  }

  return DEFAULT_ROUTE;
}

function read(): AppRoute {
  return routeOf(typeof window === "undefined" ? "" : window.location.hash);
}

/**
 * Telas de equipe (monitor, balcão): o login feito nelas fica nelas, sem o
 * desvio para o catálogo da compra.
 */
export function isStaffRoute(hash: string): boolean {
  const { id } = routeOf(hash);
  return id === "monitor" || id === "balcao";
}

export function navigateHash(hash: string) {
  if (!hash.startsWith("#")) {
    window.location.hash = `#${hash}`;
    return;
  }
  window.location.hash = hash;
}

/**
 * Roteamento minimalista por hash (sem react-router).
 * Rotas: `#/cadastrar`, `#/monitor`, `#/balcao` (operador), `#/store/checkout`,
 * `#/catalog/:id[?query]`.
 */
export function useHashRoute(): AppRoute {
  const [route, setRoute] = useState<AppRoute>(read);

  useEffect(() => {
    const onChange = () => setRoute(read());
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);

  return route;
}
