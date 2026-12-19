# ADR-011 — Preço do pedido vem do catálogo do `inventory`, lido por gRPC

**Status:** Aceito

## Contexto

O `order` aceitava o preço e o nome dos itens enviados pelo cliente
(`CreateOrderRequest.items[].shop_product`, `product_price_in_cents`). O total
do pedido era o que o request dizia (US-22).

O dono do catálogo já estava decidido: `docs/partner/catalogo-regras.md`
("catálogo de consumo = `inventory`", R-050, R-051, R-093) e o modelo de
domínio de Operation + Bar colocam SKU, preço e disponibilidade em
`inventory`, associados ao Bar. Faltava decidir **como** o `order` lê o preço
no `createOrder`, que precisa dele antes de gravar o pedido.

## Decisão

1. **Catálogo no `inventory`**, schema `inventory`:
   - `CatalogProduct`: master global (id, nome), conforme R-050.
   - `ShopOffer`: vínculo `(shopId, productId)` com `priceInCents > 0` e `active`.
2. **Leitura síncrona por gRPC.** `inventory` expõe `tap.inventory.v1.CatalogService/GetShopOffers` em `INVENTORY_GRPC_URL` (default `127.0.0.1:50056`, loopback). O `order` consulta as ofertas da loja para os produtos do pedido **antes** da transação, com timeout `INVENTORY_GRPC_TIMEOUT_MS` (default 2000).
   - Qualquer falha (timeout, indisponível, erro interno) vira 503 sem gravar nem publicar nada.
   - O replay de uma chave de idempotência já gravada não consulta o catálogo.
3. **Regra no `order`.** O `inventory` só devolve as ofertas encontradas. Quem cria o pedido valida:
   - produto ofertado pela loja e ativo;
   - itens sem duplicados, com contagem e quantidade dentro dos tetos;
   - preço > 0 e total ≤ int32.

   O preço e o nome do catálogo ficam congelados no `OrderItem`.
4. **Exceção ao EDA só para leitura.** É o primeiro cliente gRPC entre serviços de domínio. Ele vale apenas para consulta. Comando síncrono entre serviços de domínio continua proibido: a saga segue por eventos.
5. **Contrato de transição.** `OrderItem.product_id` é o campo novo. `shop_product` e `product_price_in_cents` ficam `deprecated` e são ignorados, com `shop_product.id` aceito como fallback do id. A remoção futura será `BREAKING CHANGE`.
6. **Seed demo fora das migrations.** `bun run db:seed` aplica um catálogo de demonstração idempotente. A migration só cria as tabelas.

## Alternativas consideradas

| Alternativa | Por que foi descartada |
|-------------|------------------------|
| Réplica local do catálogo no `order`, mantida por eventos do `inventory` | Desacopla a disponibilidade e tem latência zero, mas exige comandos de manutenção da oferta, eventos `offer.*` e backfill. Nada disso existe, e o CRUD do catálogo está fora da US-22 |
| Serviço `catalog` novo | Contraria a decisão já tomada nos docs do partner (catálogo = `inventory`) |
| Catálogo como módulo do `order` | Idem. O `order` passaria a ser dono de oferta e disponibilidade |
| Cache do catálogo no `order` | Abre uma janela de preço obsoleto sem invalidação. Fica para quando houver eventos de oferta |

## Consequências

- **Positivas:** o total é calculado pelo backend, e um preço adulterado no request é ignorado. A regra de oferta fica no dono do catálogo e a regra do pedido no `order`.
- **Negativas:**
  - Antes, o `createOrder` não dependia do `inventory`. Agora, com o `inventory` fora, não há pedido novo (503).
  - O `dev:all` não ordena a subida dos serviços: o primeiro pedido pode dar 503 até o `inventory` subir.
  - `shopId` é a identidade legada da loja. O `Bar` do `partner` usa UUID e ainda não há ponte entre os dois.
  - O preço por festa (R-051, `party_stock`) não cabe na chave `(shopId, productId)`. O modelo é transitório para EVENT.
- **Gatilho de revisão:** quando houver CRUD de oferta com eventos, avaliar a réplica local e remover a dependência síncrona do `createOrder`. Quando houver a ponte Shop↔Bar, migrar a chave de `ShopOffer`.

> **Nota (ADR-015):** o `api-gateway` é o segundo cliente do gRPC de leitura: `ListShopCatalog` monta o catálogo da loja no webclient. Continua só leitura.
