# 05 — Infraestrutura do `inventory`: o que diverge do canônico

O padrão completo está em [`repos/order/docs/05-infrastructure-layer.md`](../../order/docs/05-infrastructure-layer.md). Este arquivo lista **só** as diferenças do `inventory`. Se algo não está aqui, é idêntico ao canônico.

## Wiring

- Módulo Prisma do serviço: `InventoryPrismaModule`, em `src/infrastructure/prisma/prisma-kernel.module.ts`.
- Delegate do event store: `{ provide: DOMAIN_EVENT_DELEGATE, useValue: 'inventoryDomainEvent' }` (o `order` usa `'orderDomainEvent'`).
- Porta de repositório: `InventoryReservationRepository` → `InventoryReservationPrismaRepository`.

Os adapters `PrismaDomainEventStore`, `PrismaOutbox`, `PrismaProcessedInboundEventRepository`, o `OutboxModule` e o `RabbitmqModule` vêm de `@tap/kernel/infrastructure` — mesma ligação `useExisting` do `order`.

## Entrypoints

- **gRPC de leitura do catálogo (ADR-011).** `CatalogGrpcController` expõe `tap.inventory.v1.CatalogService/GetShopOffers` em `INVENTORY_GRPC_URL` (default `127.0.0.1:50056`), com `GrpcExceptionFilter` local. O `order` a chama no `createOrder`.
  - A query devolve só as ofertas encontradas para `(shopId, productIds)`, com nome, preço e `active`. A validação (inexistente, inativo, tetos) é do `order`.
  - É só leitura: nada de comando síncrono, porque a saga continua pela fila.
- **`ListShopCatalog` (ADR-015).** O `api-gateway` monta o catálogo da loja (query `shopCatalog`) com as ofertas ativas, até 500, na ordem `CatalogCategory.position`, `CatalogCategory.id`, `CatalogProduct.position`, nome e id; produtos sem categoria vêm no fim, com `category_id` vazio. Também é só leitura.
- **Catálogo.** As tabelas `CatalogCategory` (título e ordem, ADR-015), `CatalogProduct` (master global, R-050, com categoria, dose, recipiente e posição opcionais) e `ShopOffer` (`shopId`, `productId`, `priceInCents > 0`, `active`) não têm event store nem outbox, porque ainda não há comando que as altere. O conteúdo de demonstração vem de `prisma/seed/demo-catalog.sql`, aplicado por `bun run db:seed`.
- O GraphQL em `:4004` existe para a query `health` (que o `realtime` faz poll) e para `eventTimeline`, usada em debug.
- `eventTimeline` vem do kernel: o `EntrypointModule` registra `OutboxEventTimelineResolver` e `OutboxEventTimeline`, que lê `messageOutbox` por `correlationId` pelo `KERNEL_PRISMA_CLIENT`. É read-path puro, fora de transação — permitido pela regra de camada.

## Consumers

Não existe pasta `saga/`: a orquestração vive no `order`. Os três consumers do `inventory` ficam em `src/application/order/`, nomeados pelo evento consumido:

| Consumer | Fila | Command |
|---|---|---|
| `order-inventory-reservation-requested.consumer.ts` | `inventory.order.inventory-reservation-requested` | `ReserveInventoryCommand` |
| `order-inventory-confirmation-requested.consumer.ts` | `inventory.order.inventory-confirmation-requested` | `ConfirmInventoryCommand` |
| `order-inventory-release-requested.consumer.ts` | `inventory.order.inventory-release-requested` | `ReleaseInventoryCommand` |

O dedupe por `inboundEventId` é feito inline em cada handler (o `order` extrai o mesmo bloco para o helper `saga/inbound-dedupe.ts`).

## Estoque e simulação de falha

`ReserveInventoryHandler` reserva contra o saldo real de cada `(shopId, productId)`, tudo ou nada (US-29, [ADR-014](../../../docs/adr/ADR-014-estoque-real-no-inventory.md)); detalhes no [README do docset](./README.md#estoque-adr-014). A falha por sorteio só existe com `INVENTORY_SIMULATE_FAILURE_RATE` (0 a 1, padrão 0), para demo do caminho de compensação; ela falha com `code: SIMULATED` antes de tocar no saldo. Para provocar falta de estoque sem a flag, peça mais de 3 unidades de `demo-estoque-baixo`.
