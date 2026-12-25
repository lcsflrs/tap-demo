# Serviços, eventos e sagas — tap-eda

> Documento de referência do estado **atual** do monorepo (revisado em dez/2026). Descreve
> como os serviços se relacionam, quais eventos trafegam no broker e como a
> saga de pedidos é orquestrada.

---

## 1. Visão geral

O **tap-eda** é um playground de arquitetura orientada a eventos (EDA) que
simula o processamento de pedidos de e-commerce. Vários serviços NestJS
independentes compartilham um exchange RabbitMQ (`tap-eda.events`) e expõem
seu comportamento em tempo real para um frontend React.

```mermaid
flowchart LR
  subgraph sync["Comunicação síncrona"]
    WC[webclient]
    AG[api-gateway :4001 GraphQL]
    ORgrpc[order gRPC :50052]
    ORhttp[order GraphQL :4002]
    RT[realtime :4005]
    WC --> AG
    AG -->|gRPC| ORgrpc
    AGpay[payment gRPC :50054]
    AGauth[auth gRPC :50053]
    AG -->|gRPC| AGpay
    PT[partner :4007] -->|ResolveSeller| AGpay
    PT -->|AuthSubjectExists| AGauth
    AG -->|gRPC| AGauth
    AGinv[inventory gRPC :50056]
    AG -->|gRPC catálogo| AGinv
    ORgrpc -.->|mesmo processo| ORhttp
    RT -->|health poll GraphQL| ORhttp
    WC --> RT
  end

  subgraph async["Comunicação assíncrona (RabbitMQ)"]
  EX((tap-eda.events))
  ORhttp --> EX
  EX --> ORhttp
  EX --> PY[payment :4003]
  EX --> IV[inventory :4004]
  EX --> RT
  PY --> EX
  IV --> EX
  PT --> EX
  end
```

**Dois planos de comunicação:**

| Plano | Protocolo | Uso |
|-------|-----------|-----|
| **Commands / queries (BFF)** | GraphQL no api-gateway → gRPC no order (`:50052`), auth (`:50053`), payment (`:50054`) e inventory (`:50056`, só leitura) | Pedidos e fichas (ADR-016); login; wallet/cartão; catálogo da loja |
| **Health / dev no order** | GraphQL HTTP `:4002` | Health poll do `realtime`; Playground local |
| **Identidade do Worker** | `partner` → gRPC em `auth` (`:50053`) | `AuthSubjectExists` antes de incluir um Worker |
| **Aptidão do Seller** | `partner` → gRPC em `payment` (`:50054`) | `ResolveSeller` antes da ativação de um Bar |
| **Eventos de domínio** | RabbitMQ topic exchange | Saga, integração entre bounded contexts, monitor em tempo real |

Contratos gRPC versionados em [`repos/contracts/proto/`](../repos/contracts/proto/).

`order`, `payment`, `inventory` e `partner` publicam eventos de negócio via
Transactional Outbox. O `api-gateway` e o `realtime` não publicam esses eventos.

---

## 2. Mapa de serviços

| Serviço | Porta | Schema PG | Papel | Padrão arquitetural |
|---------|-------|-----------|-------|---------------------|
| **webclient** | 5173 (Vite) | — | UI React. Cadastro de pedidos + monitor de eventos em tempo real | SPA |
| **api-gateway** | 4001 | — | BFF GraphQL. Delega ao `order` (`:50052`), `auth` (`:50053`) e `payment` (`:50054`) via gRPC e lê o catálogo do `inventory` (`:50056`). Sem DB, sem broker | BFF |
| **order** | 4002 (+ gRPC 50052) | `orders` | **Orquestrador da saga.** Cria fichas e pedidos (a leitura da ficha cria o pedido, ADR-016), emite comandos `order.*-requested` e reage a fatos dos participantes. Expõe gRPC para o BFF e GraphQL para health/dev | DDD + CQRS + Outbox |
| **payment** | 4003 (+ gRPC 50054) | `payment` | Saga: consome `order.payment-requested`, emite `payment.approved` / `payment.failed`. Wallet síncrono (cartão/preferência) via gRPC (ADR-008) e aptidão do Seller via `ResolveSeller` (ADR-009) | DDD + CQRS + Outbox + gRPC sync |
| **auth** | 4006 (+ gRPC 50053) | `auth` | Identity síncrono (OTP email + Google; CPF e telefone, ADR-018). Sem RabbitMQ/outbox (ADR-007) | CQRS + gRPC sync |
| **inventory** | 4004 | `inventory` | Consome `order.inventory-*-requested`, reserva, confirma e libera contra o saldo real por (loja, produto) e aceita ajuste de estoque (ADR-014); falha sorteada só com `INVENTORY_SIMULATE_FAILURE_RATE` | DDD + CQRS + Outbox |
| **realtime** | 4005 | — | Fan-out read-only. Consome **todos** os eventos (`#`) e expõe via GraphQL Subscription `domainEvents`, com JWT no handshake: o cliente vê só os próprios eventos (payload por allowlist) e a stream completa exige `scope: ALL` com `REALTIME_MONITOR_ENABLED` (ADR-013). Também faz health poll dos demais serviços | PubSub + WS |
| **partner** | 4007 (gRPC 50055 reservada) | `partner` | Comandos internos de Partner, Operation, Bar e Workers. Consulta a aptidão do Seller em `payment` e a identidade do Worker em `auth`. Fica fora da saga de Order ([ADR-009](./adr/ADR-009-partner-operation-bar.md)) | DDD + CQRS + Outbox |

O andamento do `partner` e os gates P-01 a P-05 ficam em
[`docs/partner/operation-bar-progress.md`](./partner/operation-bar-progress.md).
O wallet (cartão e preferência) é síncrono e vive no `payment`
([ADR-008](./adr/ADR-008-payment-wallet-sync.md)); o `auth` não usa broker nem
outbox ([ADR-007](./adr/ADR-007-auth-identity-sync.md)).

### Serviços planejados mas ainda não implementados

- **notification** — mencionado no README original; ainda não existe em `repos/`.

### Scripts de desenvolvimento (raiz)

```bash
bun dev:all         # todos os serviços (hot-reload)
bun dev:api         # api-gateway
bun dev:order       # order
bun dev:payment     # payment
bun dev:inventory   # inventory
bun dev:realtime    # realtime
bun dev:auth        # auth
bun dev:partner     # partner
bun dev:webclient   # frontend
```

---

## 3. Modelo de eventos

### Exchange e routing keys

- **Exchange:** `tap-eda.events` (topic, durable)
- **Routing key** = `eventType` do envelope (ex.: `order.created`, `payment.approved`)
- Declaradas em `src/domain/events/routing-keys.ts` de cada serviço de domínio

### Envelope canônico

Todo evento publicado segue o mesmo contrato (`domain-event.envelope.ts`):

```ts
type DomainEventEnvelope<T> = {
  eventId: string;           // UUID — chave de idempotência
  eventType: string;         // = routing key
  eventVersion: number;      // começa em 1
  occurredAt: string;        // ISO-8601
  producer: string;          // 'order-service' | 'payment-service' | 'inventory-service'
  correlationId: string;     // amarra todo o fluxo de um pedido
  causationId?: string;      // eventId que causou este evento
  payload: T;
  metadata?: Record<string, unknown>;
};
```

### Transactional Outbox

Nenhum handler publica direto no RabbitMQ. O fluxo de escrita é sempre:

```
Handler @Transactional
  → muta agregado
  → append no event store (OrderDomainEvent, etc.)
  → enqueue na MessageOutbox (status=PENDING)
  → commit da transação
OutboxWorker (assíncrono)
  → rabbitmq.publish(routingKey, envelope)
  → marca PUBLISHED
```

### Idempotência (at-least-once)

O broker entrega **pelo menos uma vez**. Consumidores dos serviços de domínio
deduplicam por `eventId` via tabela `ProcessedInboundEvent`, na mesma transação
do handler. O `realtime` **não** deduplica — é responsabilidade do cliente
filtrar por `eventId` se necessário.

---

## 4. Catálogo de eventos

### Eventos emitidos pelo `order`

| Routing key | Tipo | Quando |
|-------------|------|--------|
| `order.created` | Fato | Pedido criado (`CreateOrderHandler`) |
| `order.inventory-reservation-requested` | Comando de integração | Saga inicia reserva de estoque |
| `order.payment-requested` | Comando de integração | Estoque reservado → solicita pagamento. Leva `paymentMethod` (`BALANCE` \| `CARD`) e `cardId`, opcionais, vindos da ficha ([ADR-017](./adr/ADR-017-saldo-e-metodo-de-pagamento-na-saga.md)) |
| `order.inventory-confirmation-requested` | Comando de integração | Pagamento aprovado → confirma estoque |
| `order.inventory-release-requested` | Comando de compensação | Pagamento falhou → libera estoque |
| `order.completed` | Fato terminal | Saga concluída com sucesso |
| `order.failed` | Fato terminal | Saga falhou (inventory ou após compensação) |
| `order.saga-timed-out` | Fato | O watchdog expirou o passo da saga (`action`: `FAILED`, `COMPENSATION_REQUESTED`, `CONFIRMATION_REEMITTED`, `RELEASE_REEMITTED`, `ESCALATED`) |

### Eventos emitidos pelo `payment`

| Routing key | Tipo | Quando |
|-------------|------|--------|
| `payment.approved` | Fato | Saldo debitado, ou gateway aprovou (simulador: ~80%, estável por pedido) |
| `payment.failed` | Fato | Gateway recusou (simulador: ~20%), ou `Insufficient balance`, `Card not found`, `Card not authenticated`, `Card blocked`, `Invalid payment method`, `Stale payment request` (ADR-017) |

O `payment` autoriza pela porta `PaymentGateway` (hoje o `FakePaymentGateway`, configurado por `FAKE_GATEWAY_*`). A chave de idempotência é `order-payment:<orderId>` e o `paymentId` é um UUID v5 dela, então reentregas e retries chegam ao mesmo pagamento. O handler trava o pedido (`pg_advisory_xact_lock`), consulta `getStatus` antes de `authorize` e só autoriza se o gateway ainda não decidiu. Timeout depois de enviar vira `IndeterminateOutcomeError` e a mensagem vai para a DLQ com `x-tap-dlq-reason: indeterminate`, sem retry; o que fazer antes do replay está em [`replay-da-dlq.md`](./recipes/replay-da-dlq.md). Gateway indisponível antes de enviar segue o retry `fast`.

Com `paymentMethod` no comando ([ADR-017](./adr/ADR-017-saldo-e-metodo-de-pagamento-na-saga.md)): `BALANCE` debita `CustomerWallet.balanceInCents` por update condicional e grava um `WalletLedgerEntry` (um débito por pedido), na mesma transação do `Payment`, sem chamar o gateway; `CARD` procura o cartão na wallet do cliente e manda o token ao gateway. Comando com método e `createdAt` mais velho que `PAYMENT_MAX_REQUEST_AGE_MS` (5 min) é recusado sem cobrar (no cartão, depois de consultar o gateway: uma cobrança já feita converge). Sem método, o caminho é o de antes.

### Eventos emitidos pelo `inventory`

| Routing key | Tipo | Quando |
|-------------|------|--------|
| `inventory.reserved` | Fato | Reserva bem-sucedida |
| `inventory.failed` | Fato | Reserva falhou: falta de saldo (`code: OUT_OF_STOCK`, com `productId`, `requested` e `available`) ou sorteio da flag de demo (`code: SIMULATED`), ADR-014 |
| `inventory.confirmed` | Fato | Estoque confirmado após pagamento |
| `inventory.released` | Fato | Estoque liberado (compensação) |
| `inventory.stock-adjusted` | Fato | Entrada ou ajuste de estoque pela mutation `adjustStock` (ADR-014) |

### Eventos emitidos pelo `partner`

| Routing key | Tipo | Quando |
|-------------|------|--------|
| `operation.seller-selected` | Fato v1 | Primeira seleção de Seller vinculado ao Partner da Operation |
| `bar.activated-for-charging` | Fato v1 | Primeira ativação após confirmação do Seller da Operation dona |
| `operation.worker-access-activated` | Fato v1 | Worker ganha acesso operacional |
| `operation.worker-access-deactivated` | Fato v1 | Worker perde acesso operacional |

O producer é `partner-service`. A ativação inclui somente `barId`,
`ownerOperationId` e `activatedAt` no payload. O comando não cria pedido
nem movimenta dinheiro. Uma repetição não gera outro fato.

As chaves `operation.worker-access-activated` e `operation.worker-access-deactivated`
estão reservadas para a gestão de Workers.

---

## 5. Saga orquestrada — Reserve → Pay → Confirm

A saga é **orquestrada pelo serviço `order`**. Os participantes (`payment`,
`inventory`) são reativos: consomem comandos e emitem fatos. O orquestrador
reage aos fatos e avança ou compensa.

### Estados internos do pedido

**`OrderStatus`** (visível no GraphQL):

| Valor | Significado |
|-------|-------------|
| `PROCESSING` | Saga em andamento |
| `COMPLETED` | Happy path concluído |
| `FAILED` | Falha terminal |

**`OrderSagaStep`** (interno, persistido mas não exposto no GraphQL):

| Passo | Significado |
|-------|-------------|
| `AWAITING_RESERVE` | Pedido criado; aguardando início da saga |
| `AWAITING_INVENTORY_RESULT` | Comando de reserva emitido; aguardando `inventory.reserved` ou `inventory.failed` |
| `AWAITING_PAYMENT` | Estoque reservado; aguardando `payment.approved` ou `payment.failed` |
| `AWAITING_CONFIRM` | Pagamento aprovado; aguardando `inventory.confirmed` |
| `AWAITING_RELEASE` | Pagamento falhou; aguardando `inventory.released` (compensação) |
| `DONE` | Saga encerrada (`COMPLETED` ou `FAILED`) |

**`OrderFailurePhase`** (metadado em falhas):

| Valor | Quando |
|-------|--------|
| `INVENTORY` | Falha na reserva de estoque |
| `PAYMENT` | Falha de pagamento (após compensação de estoque) |

### Timeout da saga (watchdog)

O `SagaWatchdogService` do `order` varre a cada `SAGA_WATCHDOG_POLL_MS` (30 s)
os pedidos `PROCESSING` cujo passo começou há mais de `SAGA_TIMEOUT_MS`
(default 10 min, acima da janela de retry dos consumers: 5 s + 30 s + 300 s).
Pedidos com comando ainda não publicado na outbox (`PENDING`, ou `CLAIMED` com
o publish preso num broker fora) ficam de fora: broker fora não é
participante calado. Cada pedido vencido vira um `TimeoutOrderSagaCommand`
transacional; o motivo de falha começa com `Saga timeout`.

| Passo vencido | O que o watchdog faz |
|---------------|----------------------|
| `AWAITING_RESERVE`, `AWAITING_INVENTORY_RESULT` | `FAILED`, fase `INVENTORY`, sem compensação |
| `AWAITING_PAYMENT` | Compensa como em `payment.failed`: emite `order.inventory-release-requested` e vai para `AWAITING_RELEASE` |
| `AWAITING_CONFIRM` | Reemite `order.inventory-confirmation-requested` até `SAGA_TIMEOUT_MAX_REEMITS` vezes; depois emite `ESCALATED` uma vez e para (sem estorno) |
| `AWAITING_RELEASE` | Reemite `order.inventory-release-requested` até o limite; depois `FAILED`, fase `PAYMENT`, motivo "liberação de estoque não confirmada" |

Cada ação emite antes `order.saga-timed-out`. O agregado ignora pedido terminal
e pedido cujo passo mudou depois do corte da varredura, por isso o watchdog é
idempotente mesmo com duas réplicas; a versão otimista cobre o resto. Evento
real que chega depois do timeout é absorvido pelas guardas de `sagaStep`, exceto
o `inventory.reserved` descrito a seguir.

Se o `inventory.reserved` chegar depois de o watchdog falhar o pedido em
`AWAITING_INVENTORY_RESULT` (inventory fora por mais que o timeout), o `order`
emite `order.inventory-release-requested` ao absorvê-lo, para não reter a reserva.

Riscos aceitos: toda queda do `payment` maior que `SAGA_TIMEOUT_MS` cobra os
pedidos sem método (caminho do gateway) que estavam em `AWAITING_PAYMENT`. O
watchdog compensa o estoque, o `payment` volta, consome o `order.payment-requested`
da fila durável e aprova, e o pedido `FAILED` absorve o `payment.approved` (não há
estorno). Com método explícito (saldo ou cartão), o `payment` recusa o comando
mais velho que `PAYMENT_MAX_REQUEST_AGE_MS`, o que reduz, mas não elimina, a
cobrança de pedido já falhado: um `payment.approved` atrasado depois do commit
ainda chega tarde e vira `warn` no `order`
([ADR-017](./adr/ADR-017-saldo-e-metodo-de-pagamento-na-saga.md)). Um
`inventory.reserved` perdido (não atrasado) em `AWAITING_INVENTORY_RESULT` retém
a reserva. Uma confirmação escalada fica `PROCESSING` até ação manual. Com os
defaults, `AWAITING_RELEASE` só vira `FAILED` depois de 4 timeouts (40 min).

### Diagrama — happy path

```
webclient
  → api-gateway.createOrder (GraphQL)
      → order.CreateOrderHandler
          [TX] Order(PROCESSING) + order.created → outbox
              → OutboxWorker → RabbitMQ

order.order-created-saga.consumer
  → StartOrderSagaHandler
      [TX] sagaStep=AWAITING_INVENTORY_RESULT
           + order.inventory-reservation-requested → outbox

inventory.order-inventory-reservation-requested.consumer
  → ReserveInventoryHandler
      [TX] InventoryReservation(RESERVED) + inventory.reserved → outbox

order.inventory-reserved-saga.consumer
  → AdvanceSagaOnInventoryReservedHandler
      [TX] sagaStep=AWAITING_PAYMENT
           + order.payment-requested → outbox

payment.order-payment-requested.consumer
  → ApprovePaymentHandler
      [TX] Payment(APPROVED) + payment.approved → outbox

order.payment-approved-saga.consumer
  → AdvanceSagaOnPaymentApprovedHandler
      [TX] sagaStep=AWAITING_CONFIRM
           + order.inventory-confirmation-requested → outbox

inventory.order-inventory-confirmation-requested.consumer
  → ConfirmInventoryHandler
      [TX] InventoryReservation(CONFIRMED) + inventory.confirmed → outbox

order.inventory-confirmed-saga.consumer
  → CompleteOrderHandler
      [TX] status=COMPLETED, sagaStep=DONE
           + order.completed → outbox
```

### Diagrama — falha na reserva de estoque

```
... (até order.inventory-reservation-requested)

inventory → inventory.failed

order.inventory-failed-saga.consumer
  → FailOrderOnInventoryFailedHandler
      [TX] status=FAILED, sagaStep=DONE, failurePhase=INVENTORY
           + order.failed → outbox
```

Sem compensação necessária — o estoque nunca foi reservado.

### Diagrama — compensação por falha de pagamento

```
... (até order.payment-requested)

payment → payment.failed

order.payment-failed-saga.consumer
  → CompensateOnPaymentFailedHandler
      [TX] sagaStep=AWAITING_RELEASE
           + order.inventory-release-requested → outbox

inventory.order-inventory-release-requested.consumer
  → ReleaseInventoryHandler
      [TX] InventoryReservation(RELEASED) + inventory.released → outbox

order.inventory-released-saga.consumer
  → MarkOrderFailedHandler
      [TX] status=FAILED, sagaStep=DONE, failurePhase=PAYMENT
           + order.failed → outbox
```

---

## 6. Matriz produtor → consumidor

| Evento | Produtor | Consumidores |
|--------|----------|--------------|
| `order.created` | order | order (saga: `StartOrderSaga`), realtime |
| `order.inventory-reservation-requested` | order | inventory, realtime |
| `inventory.reserved` | inventory | order (saga: `AdvanceOnInventoryReserved`), realtime |
| `inventory.failed` | inventory | order (saga: `FailOnInventoryFailed`), realtime |
| `order.payment-requested` | order | payment, realtime |
| `payment.approved` | payment | order (saga: `AdvanceOnPaymentApproved`), realtime |
| `payment.failed` | payment | order (saga: `CompensateOnPaymentFailed`), realtime |
| `order.inventory-confirmation-requested` | order | inventory, realtime |
| `inventory.confirmed` | inventory | order (saga: `CompleteOrder`), realtime |
| `order.inventory-release-requested` | order | inventory, realtime |
| `inventory.released` | inventory | order (saga: `MarkOrderFailed`), realtime |
| `order.completed` | order | realtime |
| `order.failed` | order | realtime |
| `order.saga-timed-out` | order | realtime |
| `inventory.stock-adjusted` | inventory | realtime |
| `operation.seller-selected` | partner | realtime |
| `bar.activated-for-charging` | partner | realtime |
| `operation.worker-access-activated`, `operation.worker-access-deactivated` | partner | realtime |

Cada consumidor de domínio usa uma **fila durável** com binding na routing key
específica. O `realtime` usa fila **efêmera** (`autoDelete`, binding `#`) por
instância — não acumula backlog.

---

## 7. Onde vive cada peça no código

### Orquestrador (`order`)

```
repos/order/src/application/
  order/commands/create-order.handler.ts     ← entrada GraphQL
  saga/
    consumers/                               ← 7 consumers (fino: parse → commandBus)
    commands/                                ← 8 handlers de saga (inclui o timeout)
    watchdog/saga-watchdog.service.ts        ← varredura de passos vencidos
    inbound-dedupe.ts                        ← dedupe por eventId

repos/kernel/src/application/@shared/
  domain-event.publisher.ts                  ← outbox transacional (@tap/kernel)

repos/order/src/domain/
  model/order.aggregate.ts                   ← transições de sagaStep + eventos
  events/routing-keys.ts                     ← todas as routing keys
```

### Participantes

| Serviço | Consumer | Handler |
|---------|----------|---------|
| payment | `order-payment-requested.consumer.ts` | `approve-payment.handler.ts` |
| inventory | `order-inventory-reservation-requested.consumer.ts` | `reserve-inventory.handler.ts` |
| inventory | `order-inventory-confirmation-requested.consumer.ts` | `confirm-inventory.handler.ts` |
| inventory | `order-inventory-release-requested.consumer.ts` | `release-inventory.handler.ts` |

### Fora da saga (`auth`, `partner`)

```
repos/auth/src/application/auth/commands/   ← OTP por e-mail e login Google (gRPC :50053, sem broker)
repos/partner/src/application/              ← provisionPartner, provisionPartnerSeller,
                                               createEstablishment, createBar,
                                               selectOperationSeller, activateBarForCharging
repos/partner/src/domain/events/            ← seleção de Seller, ativação de Bar e acesso de Worker
```

### Fan-out (`realtime`)

```
repos/realtime/src/application/event-stream/
  domain-event.consumer.ts    ← binding "#" no exchange
  event-stream.service.ts     ← PubSub in-memory → Subscription GraphQL

repos/realtime/src/infrastructure/entrypoint/
  domain-event.resolver.ts    ← subscription domainEvents(scope?, correlationId?, eventTypes?, producers?)
```

### BFF (`api-gateway`)

```
repos/api-gateway/src/infrastructure/
  grpc/grpc-clients.module.ts  ← client gRPC (ORDER_GRPC_URL, :50052)
  clients/order.client.ts      ← delega createOrder, orderById, eventTimeline via gRPC
  entrypoint/order.resolver.ts ← delegação pura ao OrderClient
repos/contracts/proto/order/v1/order.proto  ← contrato tap.order.v1
```

### Frontend (`webclient`)

- **Cadastrar pedido:** mutation `createOrder` → api-gateway (4001)
- **Monitor:** subscription `domainEvents(scope: ALL)` → realtime (4005/ws), com login
- Labels dos eventos: `repos/webclient/src/features/monitor/lib/event-labels.ts`

---

## 8. Rastreabilidade

Todo fluxo de um pedido compartilha o mesmo **`correlationId`**:

1. Gerado no `CreateOrderHandler` pelo `DomainEventPublisher`
2. Retornado na resposta GraphQL de `createOrder`
3. Propagado em todos os envelopes subsequentes
4. Usado pelo webclient para filtrar a timeline no monitor

O **`causationId`** de cada evento aponta para o `eventId` do evento que o
causou, formando uma cadeia causal rastreável.

---

## 9. Regras de negócio simuladas

| Serviço | Regra | Probabilidade |
|---------|-------|---------------|
| payment | Aprovação do pagamento | ~80% `payment.approved`, ~20% `payment.failed` |
| inventory (reserva) | Saldo real por (loja, produto) desde a US-29 (ADR-014); falha sorteada só com `INVENTORY_SIMULATE_FAILURE_RATE` | 0% de falha sem causa de estoque (padrão) |
| inventory (confirmação/liberação) | Sempre determinístico após comando válido | 100% sucesso |

Parcelas do pedido: entre 1 e 3 (`Order.create` valida).

---

## 10. Garantias e limitações

| Aspecto | Comportamento |
|---------|---------------|
| Entrega de eventos | At-least-once (outbox + retry do worker) |
| Ordenação | Garantida por agregado dentro da transação; **não** garantida entre routing keys |
| Isolamento de dados | Cada serviço tem schema PG próprio (`?schema=orders`, `payment`, `inventory`) |
| Saga | Orquestração centralizada no `order`; compensação para falha ou timeout de pagamento; watchdog expira passos sem resposta |
| Realtime | Single-instance (PubSub em memória); multi-instância exigiria Redis/Kafka |

---

## 11. Documentação complementar

| Recurso | Conteúdo |
|---------|----------|
| [`AGENTS.md`](../AGENTS.md) | Orientações para agentes de IA |
| [`.cursor/rules/events-overview.mdc`](../.cursor/rules/events-overview.mdc) | Regra Cursor com overview de eventos |
| [`repos/order/docs/`](../repos/order/docs/README.md) | Docset canônico de padrões (DDD, CQRS, outbox) |
| [`repos/realtime/docs/`](../repos/realtime/docs/README.md) | Detalhes do fan-out e health watcher |

---

## 12. Resumo visual da saga

```
                    ┌─────────────────────────────────────────────────────────┐
                    │                     ORDER (orquestrador)               │
                    │  PROCESSING ──────────────────────────────► COMPLETED   │
                    │       │                                        ▲         │
                    │       │ inventory.failed                         │         │
                    │       ├──────────────────────────────────► FAILED (INV)   │
                    │       │                                                  │
                    │       │ payment.failed → release → inventory.released     │
                    │       └──────────────────────────────────► FAILED (PAY)   │
                    └─────────────────────────────────────────────────────────┘
                                          │
          ┌───────────────────────────────┼───────────────────────────────┐
          ▼                               ▼                               ▼
    INVENTORY                         PAYMENT                        REALTIME
  reserve / confirm / release        approve / fail                  fan-out → UI
```

**Sequência feliz:** Reserve → Pay → Confirm → `order.completed`

**Falha inventory:** `inventory.failed` → `order.failed` (sem compensação)

**Falha payment:** `payment.failed` → release → `inventory.released` → `order.failed`
