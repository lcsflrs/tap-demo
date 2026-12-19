# US-30a — Catálogo da loja vindo do `inventory`

**Tier:** 5 (produto)
**Tipo:** Integração
**Parte de:** US-30 ([ADR-015](../adr/ADR-015-compra-do-webclient-pelo-eda.md))
**Depende de:** US-22 (catálogo e preço no backend)

---

## História

> Como **cliente da loja**,
> quero **ver o catálogo que o sistema realmente vende**,
> para que **o produto que escolho exista, com o preço que será cobrado**.

---

## Escopo

### Dentro

1. Categorias no `inventory` (`CatalogCategory`: id, título, ordem) e, no produto, categoria, dose e recipiente.
2. RPC `CatalogService.ListShopCatalog(shopId)`: ofertas ativas da loja, com as categorias usadas.
3. Query pública `shopCatalog(shopId)` no `api-gateway`, por gRPC ao `inventory`.
4. O webclient carrega o catálogo pela query; saem `catalog-items.ts` e `tapApi.getShopCatalog`.
5. Seed com os produtos do antigo mock na loja 1.

### Fora

- Checkout, ficha e QR (US-30b).
- Disponibilidade de estoque no catálogo, imagens e paginação.

---

## Critérios de aceite

1. `shopCatalog(shopId: 1)` devolve os produtos ativos da loja 1 com categoria, dose, recipiente e preço, na ordem das categorias.
2. Produto inativo ou de outra loja não aparece.
3. O webclient abre o catálogo sem `VITE_TAP_API_URL`.
4. Com o `inventory` fora do ar, o gateway responde 503 e o webclient mostra o erro do catálogo.
