# 05 — Camada de Infraestrutura

## Responsabilidade

Implementar as **portas** declaradas no domínio. Abrigar adapters técnicos (Prisma, RabbitMQ) e os **entrypoints** (resolvers GraphQL).

## Ligação porta ↔ adapter (`infrastructure.module.ts`)

```1:31:repos/order/src/infrastructure/infrastructure.module.ts
import { Module } from '@nestjs/common';
import { DomainEventStore } from 'src/domain/events/domain-event.store';
import { Outbox } from 'src/domain/outbox/outbox';
import { OrderRepository } from 'src/domain/repositories/order.repository';
import { PrismaDomainEventStore } from './events/prisma-domain-event.store';
import { OutboxModule } from './outbox/outbox.module';
import { PrismaOutbox } from './outbox/prisma-outbox';
import { PrismaModule } from './prisma/prisma.module';
import { RabbitmqModule } from './rabbitmq/rabbitmq.module';
import { OrderPrismaRepository } from './repositories/order-prisma.repository';

@Module({
  imports: [PrismaModule, RabbitmqModule, OutboxModule],
  providers: [
    OrderPrismaRepository,
    PrismaDomainEventStore,
    PrismaOutbox,
    { provide: OrderRepository, useExisting: OrderPrismaRepository },
    { provide: DomainEventStore, useExisting: PrismaDomainEventStore },
    { provide: Outbox, useExisting: PrismaOutbox },
  ],
  exports: [
    PrismaModule,
    RabbitmqModule,
    OrderRepository,
    DomainEventStore,
    Outbox,
  ],
})
export class InfrastructureModule {}
```

Padrão: registrar a implementação concreta como provider e usar `useExisting` para apontar o contrato abstrato à mesma instância. Isso preserva injeção por construtor sem strings nem `@Inject`.

## Prisma

### `PrismaService`

- `@Injectable()` com ciclo `OnModuleInit`/`OnApplicationShutdown` (desconecta só depois de HTTP e gRPC fecharem; ver Shutdown).
- Usa `@prisma/adapter-pg` (driver adapter). `DATABASE_URL` é obrigatório (carregado via `dotenv/config` no `main.ts`).
- Expõe `readonly client: PrismaClient`.
- Queries de leitura podem usar o client fora do `TransactionHost` (ver `OutboxEventTimeline` no kernel, que alimenta `eventTimeline`). Escritas passam pelo `TransactionHost`.

### `PrismaModule`

- `@Global()` — disponível em toda a aplicação.
- Provê `PrismaService` **e** `PrismaClient` (via factory que extrai `prisma.client`). Isso permite que `OutboxWorkerService` receba `PrismaClient` direto por construtor.

### Transações com CLS

- `ClsModule.forRoot(...)` com `ClsPluginTransactional` + `TransactionalAdapterPrisma` é configurado no `AppModule`.
- `prismaInjectionToken: PrismaClient` + `sqlFlavor: 'postgresql'`.
- Adapters dentro de `@Transactional()` usam `TransactionHost<TransactionalAdapterPrisma>` e acessam a tx via `this.txHost.tx`.

Template de repositório Prisma:

```ts
@Injectable()
export class OrderPrismaRepository extends OrderRepository {
  constructor(
    private readonly txHost: TransactionHost<TransactionalAdapterPrisma>,
  ) {
    super();
  }

  async save(order: Order) {
    const created = await this.txHost.tx.order.create({
      data: OrderMapper.toPersistence(order),
    });
    return { createdAt: created.createdAt };
  }
  // ...
}
```

### Mappers

- `infrastructure/repositories/<aggregate>.mapper.ts` com duas funções estáticas:
  - `toPersistence(aggregate) -> Prisma.XCreateInput` (ou `UpdateInput`).
  - `toDomain(row) -> Aggregate` (usando `Aggregate.fromJSON(...)`).
- Conversões de tipo (`String(shopId)`, `parseInt`) vivem aqui — nunca no domínio.

## Event Store (`infrastructure/events/prisma-domain-event.store.ts`)

- Implementa `DomainEventStore` usando o model `OrderDomainEvent` (por ora).
- `append` insere com o `eventId` vindo do domínio (reuso obrigatório).
- `nextVersion(aggregateType, aggregateId)` filtra pelos dois identificadores, faz `findFirst` por `aggregateVersion desc` e soma 1. A unicidade canônica é garantida pela constraint `(aggregateType, aggregateId, aggregateVersion)` no Prisma — se duas escritas concorrentes tentarem a mesma versão, uma falha e é retentada. Schemas com um único tipo de aggregate podem manter a constraint equivalente `(aggregateId, aggregateVersion)`.
- **Nota arquitetural:** o model está acoplado à tabela `OrderDomainEvent` com FK para `Order`. A promoção para um `DomainEventLog` genérico é prevista; quando acontecer, só muda o delegate Prisma aqui — o contrato `DomainEventStore` e o publisher **não** mudam.

## Outbox

### `PrismaOutbox` (adapter do contrato `Outbox`)

- Insere na tabela `MessageOutbox` dentro da mesma tx (via `txHost.tx`).
- Conecta a linha ao `OrderDomainEvent` por `domainEventId` quando existe. Isso permite rastreabilidade stream ↔ mensagem.

### `OutboxWorkerService`

- `@Injectable()` com `OnApplicationBootstrap`; a drenagem no shutdown é registrada no `ShutdownCoordinator` (ver Shutdown).
- Loop via `setInterval`. Cada ciclo:
  1. **Reaper:** devolve a `PENDING` as linhas `CLAIMED` com `claimedAt` mais velho que `OUTBOX_CLAIM_TIMEOUT_MS` (réplica que morreu). Não conta tentativa.
  2. **Claim:** numa transação curta, `pg_advisory_xact_lock(hashtext('tap-outbox-claim:<schema>'))` serializa as réplicas, e um `UPDATE … WHERE id IN (picked)`, com `picked` numa CTE `MATERIALIZED` com `FOR UPDATE SKIP LOCKED`, marca até `OUTBOX_BATCH_SIZE` linhas `PENDING` como `CLAIMED` com `claimedBy` (UUID da instância) e `claimedAt` (UTC). Uma linha cujo `correlationId` já tem outra `CLAIMED` fica para depois: nenhuma réplica pega a continuação de um fluxo que outra tem em mão. Uma linha devolvida pelo broker (sem fila) fica fora do claim durante o backoff (`claimedAt` numa linha `PENDING` marca o início dele), e as linhas mais novas do mesmo `correlationId` esperam com ela.
  3. **Grupos:** `groupForPublication` junta as linhas do lote por `correlationId` e por `envelope.aggregateId` (união transitiva) e ordena cada grupo por `createdAt`, `id`. A ordem por agregado vale dentro do lote; entre réplicas, só a do `correlationId`.
  4. **Publicação:** até `OUTBOX_PUBLISH_CONCURRENCY` grupos em paralelo; dentro do grupo, em sequência. Se uma linha falha, o grupo para e o resto volta a `PENDING` sem contar tentativa. Se o claim passou de metade de `OUTBOX_CLAIM_TIMEOUT_MS`, o resto também é devolvido, para o reaper de outra réplica não o publicar em paralelo.
  5. **Fim:** `PUBLISHED` limpa o claim. Falha devolve a `PENDING` (ou `FAILED` ao esgotar) só se a linha ainda for desta instância (filtro por `claimedBy` e `status = CLAIMED`; a devolução sem fila grava por SQL, para marcar o backoff com o relógio do banco).
- Várias réplicas do mesmo serviço podem rodar o worker ao mesmo tempo (US-13). Linhas `FAILED` só saem por replay manual: [`docs/recipes/replay-outbox-failed.md`](../../../docs/recipes/replay-outbox-failed.md).
- `OutboxHealth` (exportado pelo `OutboxModule`) alimenta `health.outboxFailed` e `health.outboxStalePending`.
- Variáveis de ambiente (com defaults):
  - `OUTBOX_WORKER_ENABLED` (default `true`)
  - `OUTBOX_POLL_MS` (default `1000`)
  - `OUTBOX_BATCH_SIZE` (default `50`)
  - `OUTBOX_MAX_ATTEMPTS` (default `10`)
  - `OUTBOX_SHUTDOWN_DRAIN_MS` (default `5000`)
  - `OUTBOX_POST_PUBLISH_BACKOFF_MS` (default `100,500,2000` — csv)
  - `OUTBOX_PUBLISH_CONCURRENCY` (default `8`) — grupos publicados em paralelo por ciclo
  - `OUTBOX_CLAIM_TIMEOUT_MS` (default `60000`) — idade a partir da qual o reaper devolve um claim
  - `OUTBOX_STALE_PENDING_MS` (default `60000`) — limite do `health.outboxStalePending`
  - `OUTBOX_OPTIONAL_ROUTING_KEYS` (default vazio) — routing keys publicadas sem `mandatory` (CSV; `prefixo.*` ou `prefixo.#` valem como prefixo)
  - `OUTBOX_UNROUTABLE_BACKOFF_MS` (default `5000`) — intervalo entre tentativas de uma linha devolvida
  - `OUTBOX_UNROUTABLE_MAX_AGE_MS` (default `600000`) — idade (desde o `createdAt`) a partir da qual uma devolução leva a linha a `FAILED`

### Semântica at-least-once (crítico)

A lógica de publicação respeita três invariantes:

1. **Falha ao publicar no broker:** incrementa `attempts`, grava `lastError`. Se `attempts >= maxAttempts` → `status = FAILED`. Caso contrário volta a `PENDING`. Exceção: mensagem devolvida (sem fila) ignora `maxAttempts`, volta a `PENDING` com backoff e só vai a `FAILED` depois de `OUTBOX_UNROUTABLE_MAX_AGE_MS`.
2. **Publicou no broker mas falhou ao marcar `PUBLISHED`:** tenta retry inline com backoff (`postPublishBackoffMs`). Se todos falharem, desiste — **sem** incrementar `attempts` (o envio foi bem-sucedido). A linha fica `CLAIMED` até o reaper devolvê-la, depois de `OUTBOX_CLAIM_TIMEOUT_MS`, e então é re-publicada. Consumidor **precisa deduplicar por `eventId`**.
3. **Shutdown gracioso:** drena a iteração em curso por até `shutdownDrainMs` e devolve a `PENDING` os claims que ainda são desta instância. Se a réplica morrer sem shutdown, o reaper de outra faz isso.

```27:39:repos/kernel/src/infrastructure/outbox/outbox-worker.service.ts
/**
 * Publica a MessageOutbox no exchange topic, com várias réplicas do mesmo
 * serviço lendo a mesma tabela.
 *
 * Cada ciclo: devolve claims órfãos (reaper), reserva um lote (`CLAIMED`) numa
 * transação curta e publica fora dela. O lote é dividido em grupos que
 * compartilham agregado ou fluxo: dentro do grupo a publicação é sequencial,
 * grupos rodam em paralelo até `OUTBOX_PUBLISH_CONCURRENCY`.
 *
 * Semântica: at-least-once. Publicou e falhou ao marcar `PUBLISHED`: a linha
 * fica `CLAIMED`, o reaper a devolve e ela sai de novo; o consumidor deduplica
 * por `eventId`.
 */
```

## Retenção (`RetentionModule`)

Purga em lotes das tabelas de infraestrutura ([ADR-010](../../../docs/adr/ADR-010-retencao-de-tabelas-de-infraestrutura.md)). Cada serviço importa `RetentionModule.forRoot([...fábricas])` com as fábricas dos alvos que tem (a função, sem chamar: a janela é lida da env na criação do provider):

| Serviço | Alvos |
|---|---|
| order, payment, inventory | `outboxPublishedRetention`, `processedInboundRetention` |
| partner | `outboxPublishedRetention` |
| auth | `emailOtpRetention` (alvo local) |

Cada lote é um `DELETE ... WHERE <pk> IN (SELECT <pk> ... LIMIT n FOR UPDATE SKIP LOCKED)` em autocommit: transação de um statement, sem esperar linhas travadas. A tabela vem qualificada pelo schema do `PrismaModule`. `FAILED` e `PENDING`/`CLAIMED` nunca entram; a contagem de `FAILED`, quando maior que zero, sai num warn a cada execução.

| Env | Default | Efeito |
|---|---|---|
| `RETENTION_ENABLED` | `true` | `false`: nenhum timer, nada apagado |
| `RETENTION_POLL_MS` | `3600000` | intervalo entre execuções |
| `RETENTION_INITIAL_DELAY_MS` | `60000` | primeira execução depois do boot |
| `RETENTION_CATCHUP_DELAY_MS` | `60000` | próxima execução quando a anterior bateu o teto de lotes |
| `RETENTION_BATCH_SIZE` | `1000` | linhas por `DELETE` |
| `RETENTION_MAX_BATCHES_PER_RUN` | `100` | lotes por alvo por execução |
| `RETENTION_BATCH_PAUSE_MS` | `200` | pausa entre lotes |
| `RETENTION_OUTBOX_PUBLISHED_DAYS` | `30` | idade de `PUBLISHED` (por `publishedAt`); limita a `eventTimeline` |
| `RETENTION_PROCESSED_INBOUND_DAYS` | `14` | janela do dedupe; precisa cobrir retry + replay manual da DLQ |
| `RETENTION_EMAIL_OTP_DAYS` | `1` | dias depois de `expiresAt` (auth) |

Janelas em dias inválidas (não inteiras ou ≤ 0) caem no default com warn; os demais knobs inválidos caem no default em silêncio. No shutdown o job para entre lotes e espera o lote em curso: pelo drenador `retention` do `ShutdownCoordinator`, ou, sem coordenador (auth), no `beforeApplicationShutdown`, até 5 s. Atrasos acima de 2147483647 ms (limite do `setTimeout`) caem no default.

## RabbitMQ

### `RabbitmqService`

- Exchange principal: `tap-eda.events` (`topic`, `durable`).
- Topologia de retry/DLQ (declarada no kernel):
  - DLX `tap-eda.dlx` (fanout) + fila terminal `tap-eda.dlq` (durable, sem TTL).
  - Filas de trabalho com `x-dead-letter-exchange: tap-eda.dlx`.
  - Filas de retry por delay (`tap-eda.retry.<D>ms`) com TTL; ao expirar, voltam à fila de origem via **default exchange** (routing key = nome da fila de origem), sem re-publicar no exchange principal.
- Conexão via `amqp-connection-manager` (reconexão automática).
- Métodos:
  - `publish(routingKey, message)` — usado pelo **worker**, ninguém mais.
  - `subscribe(queue, routingKeys[], handler, options?)` — usado pelos consumers finos. `options.retryPolicy` é `'default'` | `'fast'` | `false` (default `'default'`).
  - `dlqDepth()` — profundidade da DLQ para o health check.
- Mensagens sempre JSON (`Buffer.from(JSON.stringify(...))`, `contentType: application/json`).
- Classificação de falha no consumo:
  - **Poison** (`PoisonMessageError` ou JSON inválido) → `nack(requeue=false)` → DLQ via DLX da fila. Sem retry.
  - **Resultado incerto** (`IndeterminateOutcomeError`: o efeito externo pode ter acontecido, ex.: timeout depois de enviar ao gateway) → publica na DLX com `x-tap-dlq-reason: indeterminate` e `ack`. Sem retry: re-tentar às cegas pode repetir o efeito. Se a publicação na DLX falhar, `nack(requeue=false)` (DLX da fila, sem o header de motivo). Em fila com `retryPolicy: false` cai no `ack` + log, como qualquer erro.
  - **Transitório** (qualquer outra exceção) → republica na fila de retry do nível, `ack` da original. Header `x-tap-attempt` conta tentativas. Esgotado o limite → publica na DLX com `x-tap-dlq-reason: retries-exhausted` e `ack`.
  - **`retryPolicy: false`** (fila efêmera do `realtime`) → `ack` + log; não declara DLX na fila.
- Dedupe (`PrismaProcessedInboundEventRepository.tryMarkProcessed`): `INSERT … ON CONFLICT DO NOTHING` (`createMany` com `skipDuplicates`). A duplicata devolve `false` sem erro, então o handler ainda pode ler o estado já gravado na mesma transação. Um INSERT que viola a unique abortaria a transação no Postgres.
- Env: `CONSUMER_RETRY_ENABLED`, `CONSUMER_RETRY_DELAYS_MS` (default `5000,30000,300000`), `CONSUMER_RETRY_DELAYS_MS_FAST` (default `1000,5000,15000`). Tentativas = `delays.length + 1`.
- Publicação (`publish`): persistente (`delivery_mode=2`), `messageId = eventId`, `timestamp` em segundos e headers `x-tap-event-id`/`x-tap-event-type`/`x-tap-correlation-id`. Com `mandatory`, uma mensagem que nenhuma fila recebe volta do broker (`basic.return`) e o `publish` lança `UnroutableMessageError`. O outbox worker publica com `mandatory`, exceto as routing keys de `OUTBOX_OPTIONAL_ROUTING_KEYS` (CSV; `prefixo.*` vale como prefixo), que são fatos que só o `realtime` lê. Mensagem devolvida não usa o limite de `OUTBOX_MAX_ATTEMPTS`: conta tentativa, grava o motivo no `lastError` e volta a `PENDING` com backoff (`OUTBOX_UNROUTABLE_BACKOFF_MS`, padrão 5 s, marcado no `claimedAt` da linha `PENDING`, para não ocupar todo lote), até a fila aparecer quando o consumidor sobe. Passada a idade `OUTBOX_UNROUTABLE_MAX_AGE_MS` (padrão 10 min, contada do `createdAt`), a devolução leva a linha a `FAILED`: sem isso o watchdog da saga, que ignora pedidos com comando ainda na outbox, nunca compensaria o pedido. Limite: o `realtime` liga uma fila em `#`; com ele no ar toda mensagem é roteável, e uma fila de consumidor que ainda não existe (primeiro boot de um ambiente novo) não é detectada. Suba os consumidores antes do `realtime` no primeiro boot.
- Migração de filas: argumentos são imutáveis. Em dev, o RabbitMQ do compose guarda filas num volume: `docker compose rm -sf rabbitmq`, `docker volume rm <projeto>_rabbitmq-data` e `bun run dev:up` (o `db:reset`, com `down -v`, também zera o broker). Em ambiente persistente: parar consumidores, `rabbitmqctl delete_queue <nome>`, subir de novo. O kernel loga mensagem acionável em `PRECONDITION_FAILED` (406).

No `order`, os sete consumers da saga vivem em `application/saga/consumers/`; em `payment` e `inventory`, em `application/<contexto-consumido>/`. Caminho de pagamento (`payment.order.payment-requested`, `order.saga.payment.approved`, `order.saga.payment.failed`) usa `retryPolicy: 'fast'`.

Replay manual a partir da DLQ: [`docs/recipes/replay-da-dlq.md`](../../../docs/recipes/replay-da-dlq.md).

## Cliente gRPC de payment em partner

O adapter de `SellerResolutionGateway` em `infrastructure/clients/` usa
`@tap/contracts/payment/v1` para o método e os codecs protobuf e
`@grpc/grpc-js` para o canal, o prazo por chamada e os status do ADR-009.
Ambos já fazem parte do workspace e são dependências diretas de partner.
O provider Nest fecha o canal ao encerrar o módulo. O prazo do cliente
é independente do limite da transação local.

## Entrypoints (`infrastructure/entrypoint/`)

### gRPC (integração BFF)

- `OrderGrpcController` expõe `tap.order.v1.OrderService` na porta `ORDER_GRPC_URL` (padrão `:50052`).
- Mesmo padrão dos resolvers GraphQL: delega a `CommandBus` / `QueryBus`.
- Contrato em `repos/contracts/proto/order/v1/order.proto`.
- `GrpcExceptionFilter` traduz `BadRequestException` / `NotFoundException` para status gRPC, `ServiceUnavailableException` para `UNAVAILABLE` (catálogo fora, US-22) e `PreconditionFailedException` para `FAILED_PRECONDITION` (ficha expirada ou de outra loja, US-30b).
- **Ficha (ADR-016).** `CreateFicha` (dono do JWT, `idempotency_key` obrigatória), `GetFicha` (só o dono; de outro cliente responde o mesmo `NOT_FOUND`) e `RedeemFicha` (o gateway só chama com o claim `operator`; recebe o `code`, o `shop_id` do balcão e o `operator_subject`; devolve os itens e o estado do pedido). `GetCounterFicha` (operador, só leitura) devolve a mesma resposta para o balcão acompanhar o pedido. Motivos de recusa vão na mensagem como código: `FICHA_NOT_FOUND`, `FICHA_EXPIRED`, `FICHA_WRONG_SHOP`, `FICHA_NOT_REDEEMED`.
- **Cliente do catálogo (ADR-011).** `InventoryCatalogClient` (`infrastructure/clients/`) implementa a porta `ProductCatalog`. Usa `ClientsModule` com o token `INVENTORY_GRPC`, `tap.inventory.v1` e `INVENTORY_GRPC_URL` (default `127.0.0.1:50056`), com timeout `INVENTORY_GRPC_TIMEOUT_MS` (default 2000).
  - Qualquer erro do `inventory` vira `ServiceUnavailableException('product catalog unavailable')`, sem repassar a mensagem crua.
  - É a única chamada síncrona do `order` a outro serviço de domínio, e só de leitura.
- **Dono (US-21).** `GetOrderById` e `GetEventTimeline` recebem `customer_id`, que o gateway tira do JWT. O controller monta sempre o escopo `{ kind: 'customer', customerId }` e nega quando o id não é inteiro > 0. Pedido de outro cliente responde o mesmo `NOT_FOUND` (`Order <id> not found`) de um id inexistente. A timeline só devolve entradas quando todos os `orderId` delas são do cliente; caso contrário, `[]`. `CreateOrder` recusa `customer_id` ≤ 0.
- O GraphQL de debug (`:4002`) usa o escopo `{ kind: 'any' }`, sem checagem de dono: fica protegido só pelo bind de rede.
- **Bind de rede.** `HOST` (listen do GraphQL) e `ORDER_GRPC_URL` têm default `127.0.0.1`: só processos da máquina (o gateway) alcançam o `order`, porque nenhum dos dois autentica o chamador. Expor na rede exige pedir `0.0.0.0` explicitamente, e o boot avisa (`warn`) quando o bind não é loopback. Um `.env` local antigo com `ORDER_GRPC_URL=0.0.0.0:50052` continua abrindo a porta: troque por `127.0.0.1`. Clientes (`ORDER_GRPC_URL` do gateway, `ORDER_GRAPHQL_URL` do realtime) de preferência apontam para `127.0.0.1`; `localhost` funciona com grpc-js e o `fetch` do Node, que tentam todos os endereços, mas pode resolver primeiro para `::1`.
- **Deploy da US-21.** Suba o gateway antes do order: o order antigo ignora o `customer_id` novo, mas o order novo nega toda leitura que chegue sem ele. Pedidos criados antes, com `customerId` aleatório do webclient, não são lidos por nenhum usuário real. Um webclient antigo que ainda envia `customerId` diferente do token recebe 403 até atualizar.

### Resolvers GraphQL

- `@Resolver()` sem decoradores extras.
- Mutations disparam `CommandBus.execute(new XxxCommand(input))`. **Nunca** chamar o handler direto.
- Queries delegam ao `QueryBus` (ex.: `eventTimeline` via `EventTimelineQuery`).
- Descrições via `description:` em cada `@Mutation` / `@Query` / `@Field`.
- DTOs (`@InputType`, `@ObjectType`) ficam em `application/<contexto>/dto/` (regra da camada — a fronteira é o resolver).

### Schema GraphQL

- `autoSchemaFile: 'src/schema.gql'` com `sortSchema: true`. O arquivo é committed para auditoria do contrato público.
- Enums do Prisma reutilizados no GraphQL via `registerEnumType(OrderStatus, { name: 'OrderStatus' })` (feito uma vez, no `.model.ts` que usa primeiro).

## Health & Bootstrap

- `HealthResolver` expõe `Query { health }` com `status` (`ok` | `degraded` | `draining` durante o shutdown), `dependencies` (`rabbitmq`, `postgres`), `uptimeSeconds`, `checkedAt` e `dlqDepth` (profundidade da fila `tap-eda.dlq`, ou `null` se indisponível).
- `main.ts` configura CORS, carrega `dotenv/config`, chama `enableGracefulShutdown(app)` e escuta na porta do serviço (`PORT`).

## Shutdown

`enableGracefulShutdown(app)` (kernel) liga os hooks do Nest para SIGTERM/SIGINT com `useProcessExit`, porque como PID 1 num container o re-envio do sinal pelo Nest seria ignorado. No primeiro sinal, ele marca o `ShutdownCoordinator` como `draining` e arma a saída forçada (`exit(1)`) ao estourar `SHUTDOWN_TIMEOUT_MS` (default `25000`). A ordem é fixa, independente da distância entre módulos:

1. `onModuleDestroy`: timers param (watchdog da saga, poller do realtime). O GraphQL segue respondendo (`stopOnApplicationShutdown: true` no `GraphQLModule`), então o health devolve `draining`.
2. `beforeApplicationShutdown` → `ShutdownCoordinator`: `RabbitmqService.stopConsuming` cancela os consumers e espera os handlers em voo darem ack/nack; delivery que ainda chega não vai ao handler, fica sem ack e volta à fila quando o canal fecha. Depois roda os drenadores registrados: o outbox para o loop, espera a iteração em curso e devolve os próprios claims. As fases usam o prazo total menos uma reserva para os fechamentos; handler que estoura avisa no log e a mensagem é reentregue (dedupe por `eventId`).
3. `dispose`: fecha HTTP e gRPC (`gracefulShutdown: true` termina as chamadas em curso). No realtime, `forceCloseConnections` derruba WebSockets abertos.
4. `onApplicationShutdown`: canais e conexão do RabbitMQ, `$disconnect` do Prisma.

Limites: escritas aceitas por HTTP/gRPC depois do drain do outbox ficam `PENDING` até outra réplica ou o próximo boot publicar. Se o drain do outbox estoura o prazo, os claims voltam a `PENDING` com a publicação ainda em curso, e uma linha já entregue ao broker pode sair de novo. Nos dois casos o at-least-once vale e o consumidor deduplica por `eventId`.

`SHUTDOWN_TIMEOUT_MS` precisa ficar abaixo do prazo que o orquestrador dá antes do SIGKILL (Kubernetes: `terminationGracePeriodSeconds`, 30 s por padrão; `docker stop`: 10 s, ajustável com `--time`). O api-gateway não usa o kernel: liga os hooks e a mesma saída forçada no próprio `main.ts`.

No Windows de desenvolvimento, `nest start --watch`/`bun --watch` podem não repassar o sinal ao processo do serviço, e `process.kill(pid, 'SIGTERM')` encerra sem rodar handler; valide o shutdown em Linux (container ou CI) ou com Ctrl+C no processo direto (`node dist/...`).
