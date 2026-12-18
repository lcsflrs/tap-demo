# inventory — Documentação para LLMs

> O docset **canônico** de padrões (arquitetura, camadas, eventos, outbox, convenções e receitas) está em [`repos/order/docs/`](../../order/docs/README.md). Leia-o integralmente antes de escrever código neste serviço — as decisões são comuns a todos os write-models (`order`, `payment`, `inventory`).

Este diretório documenta **apenas o que diverge** do canônico para o `inventory`.

## Índice local

| Arquivo | O que contém |
|---------|--------------|
| [`05-infrastructure-layer.md`](./05-infrastructure-layer.md) | Diferenças na camada de infraestrutura do inventory em relação ao `order` (ex.: queries de leitura e o catálogo). |

## Contexto do serviço

- **Porta:** 4004 (GraphQL); gRPC de leitura do catálogo em `INVENTORY_GRPC_URL` (default `127.0.0.1:50056`): `GetShopOffers` para o `order` no `createOrder` (ADR-011) e `ListShopCatalog` para o `api-gateway` montar o catálogo da loja (ofertas ativas com categoria, dose e recipiente; ADR-015)
- **Schema PG:** `inventory`
- **Producer:** `inventory-service`
- **Consome:** `order.inventory-reservation-requested`, `order.inventory-confirmation-requested`, `order.inventory-release-requested`
- **Emite:** `inventory.reserved`, `inventory.confirmed`, `inventory.released`, `inventory.failed`, `inventory.stock-adjusted` (este em `OUTBOX_OPTIONAL_ROUTING_KEYS`: só o realtime lê)

## Estoque (ADR-014)

- Saldo por `(shopId, productId)` no agregado `StockItem` (`onHand`, `reserved`). A reserva trava as linhas com `FOR UPDATE` em ordem de `productId` e reserva tudo ou nada; confirm baixa `onHand`/`reserved`, release devolve `reserved`, ambos só na transição de status.
- Diverge do canônico: o SQL de lock é cru e qualificado pelo schema (`assertSchemaName`), e o event store guarda dois agregados (`InventoryReservation` e `StockItem`).
- Entrada de estoque: mutation `adjustStock(input: { shopId, productId, delta, reason, idempotencyKey })` no GraphQL do inventory, só com `INVENTORY_ADMIN_TOKEN` e o header `x-inventory-admin-token`.
- Demo: `INVENTORY_SIMULATE_FAILURE_RATE` (0 a 1, padrão 0). Depois de `bun run db:migrate`, rode `bun run db:seed` para criar o estoque demo (o produto `demo-estoque-baixo` tem 3 unidades para demonstrar falta).

Para o fluxo completo da saga, consulte [`docs/servicos-e-eventos.md`](../../../docs/servicos-e-eventos.md).
