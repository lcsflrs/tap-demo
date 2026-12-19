# ADR-015 — Compra do webclient pelo EDA

**Status:** Aceito

## Contexto

A compra do webclient passa por um backend legado (`VITE_TAP_API_URL`, [`tap-api.ts`](../../repos/webclient/src/shared/api/tap/tap-api.ts)), em paralelo à saga que o sistema construiu (US-30). Login e wallet já vão pelo `api-gateway`. O que ainda depende do legado:

| Legado hoje | Uso | Destino |
|---|---|---|
| `GET /store/shop-catalog/:id` | Catálogo da loja (com o mock `catalog-items.ts` de reserva) | `inventory` pelo gateway (US-30a) |
| `POST /customer/create-order` + Socket.IO (`check_payment_token`, `update_order`) | Ficha com QR; o pagamento acontece quando o QR é lido no balcão | Ficha no EDA; a leitura no balcão dispara a saga (US-30b) |
| Escolha saldo × cartão no `create-order` | O legado cobra no método escolhido | A saga ainda não recebe o método (US-32) |
| `POST /payment/pix-transactions`, `POST /payment/get-pix-status` | Recarga de saldo por PIX | Migra depois (US-33) |
| `POST /signin/pendent-data` | CPF e telefone depois do login Google | Migra depois (US-33) |

## Decisão

1. **A compra migra para o EDA.** O legado não é mantido como caminho paralelo da compra. O EDA deixa de ser laboratório.
2. **O QR continua no balcão.**
   - No checkout, o cliente gera uma ficha com QR. A ficha ainda não é pedido.
   - Quando o QR é lido no balcão, a ficha vira pedido: a saga reserva o estoque (que valida o saldo **no momento da leitura**) e, em seguida, cobra.
   - O desenho da ficha, de quem lê o QR e da permissão dessa leitura é da US-30b.
3. **Catálogo pelo `inventory`, via gateway.**
   - O `inventory` ganha categorias (`CatalogCategory`: id, título e ordem) e, no produto, categoria, dose e recipiente. A RPC `CatalogService.ListShopCatalog` devolve as ofertas ativas da loja.
   - O gateway expõe a query `shopCatalog(shopId)`, sem login, como o endpoint legado. Chama o `inventory` por gRPC (`INVENTORY_GRPC_URL`, `:50056`).
   - É a primeira aresta gateway → `inventory`. Continua só de leitura, como no ADR-011.
   - O mock `catalog-items.ts` sai: sem `inventory`, o webclient mostra o erro do catálogo, em vez de produtos que não existem no backend.
   - Rejeitado: gateway → `order` → `inventory`, um salto a mais sem regra de negócio.
4. **Saldo × cartão fica para depois (US-32).** A UI mantém a escolha. Até a US-32, a saga cobra pelo gateway de pagamento configurado no `payment`, sem saber o método. Isso precisa ser implementado antes de a compra pelo EDA cobrar de verdade.
5. **PIX e dados pendentes migram depois (US-33).** Até lá, continuam no legado.

## Consequências

- O `api-gateway` passa a depender do `inventory` para o catálogo. Com o `inventory` fora do ar, `shopCatalog` responde 503 e a loja mostra o erro do catálogo, com "Tentar de novo".
- **Estado transitório entre a US-30a e a US-30b (encerrado):** enquanto a compra não passava pela saga, o webclient avisava que a geração de ficha estava indisponível em vez de chamar o `create-order` legado com os ids do `inventory`. Desde a US-30b, o checkout gera a ficha pelo gateway ([ADR-016](./ADR-016-ficha-no-order-e-leitura-pelo-operador.md)).
- `axios` e `tap-api.ts` ficam enquanto houver chamada ao legado (PIX e dados pendentes, US-33). `socket.io-client` saiu na US-30b.
- `shopCatalog` é público e sem cache nem limite de taxa no gateway: risco aceito nesta fase (rate limiting é da US-19).
- A categoria "Demonstração" do seed (produtos de teste da saga) aparece no catálogo da loja 1 até existir seed por ambiente.
- Rejeitado: manter o legado como padrão com o EDA atrás de uma flag por loja. Manteria dois catálogos e dois fluxos de compra sem prazo para acabar.
