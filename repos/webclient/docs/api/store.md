# API — Store

## GET /store/shop-catalog/{shopId}

> **Fora de uso no webclient desde a US-30a ([ADR-015](../../../../docs/adr/ADR-015-compra-do-webclient-pelo-eda.md)).** O catálogo vem da query `shopCatalog(shopId)` do `api-gateway`, que lê o `inventory` por gRPC. Este registro descreve o backend legado.

| Campo | Valor |
|-------|-------|
| **Auth** | Nenhuma |
| **Prioridade** | P2 |
| **Chamado por** | `store/products/[shopId]/page.tsx` |

**Response usada:** catálogo de produtos da loja (mesmo shape de `ProductProps[]`).

Equivalente ao `GET /party/{partyId}` mas escopado por `shopId`.
