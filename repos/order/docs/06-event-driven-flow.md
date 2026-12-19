# 06 — Fluxo Event-Driven Ponta a Ponta

> Este documento rastreia, linha por linha, o ciclo de vida de um evento de domínio usando `order.created` como referência canônica. Reproduza o mesmo padrão para qualquer novo evento.

## Passo 0 — Request chega no resolver

Cliente envia mutation GraphQL:

```graphql
mutation {
  createOrder(input: { ... }) {
    id
    status
    totalInCents
    correlationId
  }
}
```

`OrderResolver.createOrder` cria `new CreateOrderCommand(input)` e chama `commandBus.execute(...)`. Nenhuma lógica aqui — só ponte.

## Passo 0b — Preço vem do catálogo (US-22)

Antes da transação, `CreateOrderHandler` normaliza os itens e valida a cardinalidade:
- de 1 a `ORDER_MAX_ITEMS` itens;
- `productId` não vazio e sem duplicados;
- `quantity` inteira entre 1 e `ORDER_MAX_ITEM_QUANTITY`.

Com chave de idempotência, procura o replay pelo hash `v2:`. O hash não leva preço nem nome, e as linhas entram ordenadas por produto. Só no caminho de criação consulta `ProductCatalog.offersFor(shopId, productIds)`, que é o gRPC do `inventory`.

Produto não ofertado pela loja, inativo, preço ≤ 0 ou total acima de int32 resultam em `BadRequestException`, sem gravar nem publicar. Uma falha do catálogo resulta em `ServiceUnavailableException` (503). O preço e o nome lidos ficam no `OrderItem` e nos payloads de `order.created` e `order.payment-requested`. Pedido vindo de ficha leva ainda o método de pagamento (`paymentMethod`, `cardId`) só no `order.payment-requested` ([ADR-017](../../../docs/adr/ADR-017-saldo-e-metodo-de-pagamento-na-saga.md)).

## Passo 1 — Handler abre transação

`execute` valida, resolve replay e consulta o catálogo sem transação (Passo 0b); a transação abre no método privado `create`, anotado `@Transactional()`, chamado só depois do gRPC. Não anote `execute`: o gRPC passaria a segurar uma conexão Prisma. O `ClsPluginTransactional` + `TransactionalAdapterPrisma` registram uma tx Prisma no CLS (scope da requisição). Todo `TransactionHost.tx` dentro deste escopo compartilha a mesma conexão e transação.

## Passo 2 — Factory monta o agregado

`buildOrderFromCreateInput(input, lines)`, com `lines` já precificadas pelo catálogo:

1. Valida o input (lança `BadRequestException`).
2. Converte primitivos em VOs (`Id`, `Cents`), com nome e preço vindos das linhas, nunca do input.
3. Chama `Order.create(...)`.

## Passo 3 — Agregado valida invariantes e emite evento

`Order.create` valida (`items.length`, `installments`) e chama `this.apply(new OrderCreatedEvent(...))`. O evento entra na fila interna do `AggregateRoot` (`getUncommittedEvents`).

**Importante:** o `eventId` é gerado **agora**, no construtor de `DomainEvent`. Este id é o que vai amarrar stream + outbox + envelope + consumidor.

## Passo 4 — Repositório persiste o state

`orderRepository.save(order)` usa `OrderMapper.toPersistence(order)` para converter para `Prisma.OrderCreateInput` e faz `txHost.tx.order.create({ data: ... })`. Isso insere `Order` + `OrderItem`s (via nested create) na tx atual.

## Passo 5 — Publisher drena eventos e os processa um a um

`domainEventPublisher.publishFrom(order, { producer: 'order-service' })`:

1. `order.pullDomainEvents()` copia e esvazia (`commit()`) a fila interna.
2. Gera `correlationId` novo (já que `context.correlationId` foi omitido).
3. Para cada evento, chama `persistAndEnqueue`:
   - `aggregateVersion = eventStore.nextVersion(aggregateType, aggregateId)` → `SELECT ... WHERE aggregateType = ... AND aggregateId = ... ORDER BY aggregateVersion DESC LIMIT 1` e `+1`.
   - `eventStore.append(...)` → `INSERT INTO OrderDomainEvent`.
   - `envelope = buildDomainEventEnvelope(...)` com `eventId`, `eventType`, `producer`, `correlationId`, `payload`, etc.
   - `outbox.enqueue(...)` → `INSERT INTO MessageOutbox (status=PENDING)`.

**Tudo na mesma transação.** Ou tudo commita, ou nada — mesmo em falha de banco, o broker nunca vê um evento sem persistência correspondente.

## Passo 6 — Transação commita

Controle volta ao handler. Retorna `{ id, status, totalInCents, correlationId }`. O cliente já sabe o `correlationId` antes do evento ter saído do broker.

## Passo 7 — Worker assíncrono despacha a outbox

`OutboxWorkerService` roda a cada `OUTBOX_POLL_MS` ms. Em cada ciclo:

1. Devolve a `PENDING` claims órfãos (mais velhos que `OUTBOX_CLAIM_TIMEOUT_MS`) e reserva até `batchSize` linhas `PENDING` como `CLAIMED`, mais antigas primeiro, pulando fluxos que outra réplica tem em mão. Detalhes em [`05-infrastructure-layer.md`](./05-infrastructure-layer.md#outboxworkerservice).
2. Para cada linha, em grupos por `correlationId`/agregado:
   - `rabbitmq.publish(row.routingKey, envelope)` → envia ao exchange `tap-eda.events`.
   - Se falhar: incrementa `attempts`, seta `lastError`, marca `FAILED` se excedeu `maxAttempts`, senão volta a `PENDING`. O resto do grupo também volta, sem contar tentativa.
   - Se sucesso: marca `status = PUBLISHED`, `publishedAt = now()`. Se **este** update falhar (flake de DB após envio OK), tenta retry inline com `postPublishBackoff` (`100ms, 500ms, 2000ms` por padrão). Persistindo a falha, a linha fica `CLAIMED` até o reaper devolvê-la, após `OUTBOX_CLAIM_TIMEOUT_MS`, e é re-publicada — consumidor precisa deduplicar por `eventId`.

## Passo 8 — RabbitMQ entrega

Exchange `topic` encaminha para filas ligadas a routing keys matchables (`order.created`, `order.*`, `#`, etc.). Cada serviço consumidor (payment, inventory, realtime) declara sua própria fila e a binda. Filas de trabalho de domínio levam `x-dead-letter-exchange: tap-eda.dlx`.

## Passo 9 — Consumidor processa

Consumer fino valida o envelope (`parseDomainEventEnvelope`). Envelope inválido → `PoisonMessageError` → DLQ sem retry. Envelope válido → `commandBus.execute(...)`. O handler deduplica por `eventId` (`ProcessedInboundEvent`) na mesma `@Transactional()`, processa e emite novos eventos (com `causationId` = `eventId` inbound).

## Passo 9b — Falha no consumo

| Falha | Destino |
|---|---|
| JSON inválido / `PoisonMessageError` | DLQ (`tap-eda.dlq`) imediata via DLX da fila |
| `IndeterminateOutcomeError` (efeito externo talvez feito) | Publicação explícita na DLX com `x-tap-dlq-reason: indeterminate`, sem retry |
| Exceção transitória no handler | Fila de retry do nível (`tap-eda.retry.<D>ms`); após TTL volta à fila de origem |
| Tentativas esgotadas | Publicação explícita na DLX com headers `x-tap-*` |
| `retryPolicy: false` (realtime) | `ack` + log — fan-out ao vivo não re-tenta |

A re-entrega após retry **não** passa pelo exchange principal (evita re-exibir no `realtime`). Idempotência continua garantida pelo dedupe por `eventId`. Procedimento de replay: [`docs/recipes/replay-da-dlq.md`](../../../docs/recipes/replay-da-dlq.md).

## Passo 9c — Participante não responde (só no `order`)

Retry e DLQ cobrem a mensagem que chega e falha; não cobrem o participante que nunca responde. Para isso o `order` tem um gatilho de entrada que não vem do broker: o `SagaWatchdogService` (`application/saga/watchdog/`), no mesmo shape do `OutboxWorkerService` (`setInterval`, uma varredura por vez, drain no shutdown). Ele lista pedidos cujo `sagaStepChangedAt` é anterior a `now - SAGA_TIMEOUT_MS` e despacha um `TimeoutOrderSagaCommand` `@Transactional()` por pedido.

Diferenças em relação a um handler de consumer:

- **Sem `ProcessedInboundEvent`.** Não há `eventId` de entrada. A idempotência vem do agregado: `onSagaTimeout(expiredBefore, maxReemits)` ignora pedido terminal e pedido cujo passo mudou depois do corte da varredura. A versão otimista do `update` cobre a corrida que sobra (`OrderConcurrencyError` é benigno no watchdog).
- **Sem `causationId`.** O `correlationId` é o do pedido.
- **Grava só se houve evento.** Varredura sem pedido vencido não escreve nada.

Regras por passo e riscos aceitos: [`docs/servicos-e-eventos.md`](../../../docs/servicos-e-eventos.md#timeout-da-saga-watchdog).

## Passo 9d — Transição ignorada (só no `order`)

As transições do agregado `Order` toleram eventos tardios e fora de ordem: em vez de lançar, devolvem um `SagaTransition`. `{ applied: true }` segue o fluxo normal (`update` + `publishFrom`). `{ applied: false, reason }` faz o handler retornar **sem gravar** (sem `update`, sem incrementar `version`, sem publicar); só o dedupe por `eventId` commita, e a mensagem é confirmada.

O `SagaTransitionMonitor` registra cada transição ignorada com `orderId`, `sagaStep`, `status`, `eventType`, `correlationId` e `eventId`, e conta por `eventType:reason` (em memória, exposição na US-17; at-least-once: uma transação que faz rollback depois do log conta de novo na reentrega):

| `reason` | Quando | Nível |
|---|---|---|
| `TERMINAL` | pedido `COMPLETED`/`DONE`: tardio esperado | `log` |
| `TERMINAL_FAILED` | pedido `FAILED` | `log`; `warn` para `payment.approved` (cobrança sobre pedido falho, ver [replay da DLQ](../../../docs/recipes/replay-da-dlq.md)) |
| `UNEXPECTED_STEP` | pedido em andamento noutro passo | `warn`; `log` para `payment.failed` em `AWAITING_RELEASE` (o watchdog já compensou) |

A decisão de ignorar vem de uma leitura sem lock de versão. É segura por causalidade: um evento de participante só existe depois do commit do comando que o pediu, então o passo lido já é o que o gerou ou um posterior.

Exceção: `onInventoryReserved` sobre pedido falho por timeout de inventory é **aplicado**, porque emite a liberação da reserva tardia. Essa checagem vem antes da de pedido terminal.

## Invariantes ponta a ponta

| # | Invariante | Onde é garantido |
|---|---|---|
| I1 | Um evento **nunca** é publicado sem ter sido persistido no event store. | Mesma transação: append + enqueue + save. |
| I2 | Uma linha `MessageOutbox` **nunca** fica órfã de evento. | `domainEventId` conecta; FK `SetNull` preserva outbox se stream for removido. |
| I3 | `eventId` é estável em toda a cadeia (stream → outbox → broker → consumer). | Reuso do `randomUUID` gerado no `DomainEvent`. |
| I4 | `aggregateVersion` é monotônico e único por `(aggregateType, aggregateId)`. | Constraint canônica `@@unique([aggregateType, aggregateId, aggregateVersion])` em Prisma; em streams de tipo único, `(aggregateId, aggregateVersion)` é equivalente. |
| I5 | Ordem de publicação por fluxo é `createdAt` da outbox. | `orderBy: { createdAt: 'asc' }` no worker. **Não é** ordem global estrita — diferentes aggregateIds competem; use `correlationId` para narrar um fluxo. |
| I6 | `correlationId` rastreia um fluxo de ponta a ponta. | Gerado no publisher, gravado em todos os envelopes subsequentes e na outbox. Query `eventTimeline(correlationId)` lê a outbox. |

## Como debugar um fluxo

1. Faça a mutation, anote o `correlationId` retornado.
2. `query { eventTimeline(correlationId: "...") { eventType producer occurredAt payloadJson } }` — lista tudo que o `order` enfileirou para aquele fluxo, em ordem cronológica.
3. Para ver também o stream append-only (auditoria mais fiel, inclusive eventos que não saíram da outbox):
   - `SELECT * FROM "OrderDomainEvent" WHERE "aggregateId" = '<orderId>' ORDER BY "aggregateVersion"`.
4. Para ver o estado da outbox:
   - `SELECT id, status, attempts, lastError, publishedAt FROM "MessageOutbox" WHERE "correlationId" = '...'`.

## Retries e idempotência — contrato público

- **Publisher e consumer garantem "at-least-once".** O consumidor **deve** deduplicar pelo `eventId` — retries do kernel reentregam a mesma mensagem.
- **Poison não é re-tentado.** Envelope fora do contrato vai direto para a DLQ.
- **Reentrância no handler de escrita síncrona (GraphQL/gRPC) é proibida** sem chave de idempotência explícita. Se uma tx falha no lado do cliente, a retentativa gera novo `correlationId` (novo fluxo). No caminho de eventos, a chave é o `eventId` inbound.
