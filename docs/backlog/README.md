# Backlog técnico — índice

User stories derivadas da revisão de arquitetura e do harness do monorepo. A numeração segue o ranking de priorização e é estável: `US-07` é sempre o kernel compartilhado, independentemente da ordem em que o trabalho for executado.

Cada US é autocontida e escrita para ser entregue a um agente como entrada para um plano de execução. Formato: contexto com evidência do repositório, escopo dentro/fora, critérios de aceite verificáveis, notas técnicas com decisões em aberto, e riscos.

---

## Status

Fonte única de status das US. A evidência aponta para o código ou o documento que comprova o estado. Atualize esta tabela ao concluir uma US; não marque status dentro de cada arquivo de US.

Legenda: **Feito** (critérios de aceite atendidos), **Parcial** (parte do escopo entregue), **Aberto** (não iniciado no código).

| US | Status | Evidência |
|---|---|---|
| US-01 | Feito | [`repos/kernel/src/infrastructure/prisma/prisma.service.ts`](../../repos/kernel/src/infrastructure/prisma/prisma.service.ts) substituiu o `PrismaService` do `order`, sem o código de debug |
| US-02 | Feito | `start:prod` em [`repos/order/package.json`](../../repos/order/package.json) e [`repos/payment/package.json`](../../repos/payment/package.json) aponta para `dist/src/@core/main.js`, com `rootDir` fixo no `tsconfig.build.json`. O CI não roda o `start:prod` |
| US-03 | Feito | `"test": "bun test --pass-with-no-tests"` nos `package.json` dos serviços; `bun run test` passa na raiz ([`package.json`](../../package.json)) |
| US-04 | Feito | `workspaces` em [`package.json`](../../package.json) e um único [`bun.lock`](../../bun.lock) na raiz |
| US-05 | Feito | [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) e o badge no [`README.md`](../../README.md). O CI roda em pull requests e em push na `main`, não em push na `develop` |
| US-06 | Feito | [`compose.yaml`](../../compose.yaml), [`scripts/db-migrate.sh`](../../scripts/db-migrate.sh), [`scripts/db-reset.sh`](../../scripts/db-reset.sh) |
| US-07 | Feito | [`repos/kernel/README.md`](../../repos/kernel/README.md) e [`docs/adr/ADR-004-kernel-compartilhado.md`](../../docs/adr/ADR-004-kernel-compartilhado.md); nenhum `.ts` idêntico entre `order`, `payment` e `inventory` |
| US-08 | Feito | [`repos/contracts/scripts/generate.mjs`](../../repos/contracts/scripts/generate.mjs) e `contracts:verify` no [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) |
| US-09 | Feito | [`docs/adr/README.md`](../../docs/adr/README.md): ADR-001 a ADR-006 com status explícito |
| US-10 | Feito | [`repos/order/docs/08-recipes.md`](../../repos/order/docs/08-recipes.md) ("importe, não copie") e [`docs/recipes/novo-servico-participante.md`](../../docs/recipes/novo-servico-participante.md) |
| US-11 | Feito | [`repos/kernel/src/infrastructure/rabbitmq/retry-topology.ts`](../../repos/kernel/src/infrastructure/rabbitmq/retry-topology.ts) e [`scripts/verify-dlq.sh`](../../scripts/verify-dlq.sh). Fila antiga sem DLX precisa ser recriada à mão |
| US-12 | Feito | [`SagaWatchdogService`](../../repos/order/src/application/saga/watchdog/saga-watchdog.service.ts) e [`onSagaTimeout`](../../repos/order/src/domain/model/order.aggregate.ts); regras em [`servicos-e-eventos.md`](../servicos-e-eventos.md#timeout-da-saga-watchdog). Critério 8 verificado em e2e manual; entrega ao webclient via realtime não observada |
| US-13 | Feito | Claim com `SKIP LOCKED`, reaper e grupos por fluxo no [`OutboxWorkerService`](../../repos/kernel/src/infrastructure/outbox/outbox-worker.service.ts); `health.outboxFailed`/`outboxStalePending`; replay em [`replay-outbox-failed.md`](../recipes/replay-outbox-failed.md). Critério 7 verificado com 2 réplicas em Postgres real; o spec de integração só roda com `OUTBOX_IT_DATABASE_URL` (fora do CI) |
| US-20 | Feito | [`ApprovePaymentHandler`](../../repos/payment/src/application/payment/commands/approve-payment.handler.ts) com porta `PaymentGateway`, chave por pedido, `getStatus` antes de autorizar e lock por pedido; resultado incerto vai para a DLQ com `x-tap-dlq-reason: indeterminate` ([receita](../recipes/replay-da-dlq.md)). Dedupe do kernel com `ON CONFLICT DO NOTHING`. Sem spec de integração do handler com Postgres |
| US-21 | Feito | `createOrder`, `orderById` e `eventTimeline` com `GqlAuthGuard` e `customerId` do JWT; o `order` checa o dono no gRPC (404 igual para alheio e inexistente, timeline vazia) e faz bind em loopback por default. Testes em [`order-auth.e2e.spec.ts`](../../repos/api-gateway/src/infrastructure/entrypoint/order-auth.e2e.spec.ts) |
| US-22 | Feito | O `order` consulta o catálogo do `inventory` por gRPC (`CatalogService/GetShopOffers`, ADR-011) antes da transação e usa nome e preço de lá; o preço do cliente é ignorado. Produto fora da oferta da loja ou inativo dá 400, catálogo fora dá 503, hash de idempotência `v2` sem preço. Seed demo em `bun run db:seed`. Testes em [`create-order.handler.spec.ts`](../../repos/order/src/application/order/commands/create-order.handler.spec.ts) |
| US-23 | Feito | Segredos (`AUTH_JWT_SECRET`, `AUTH_OTP_PEPPER`) obrigatórios fora de `development`/`test`, OTP fixo só com `AUTH_OTP_FIXED_CODE` em dev, código enviado por SMTP (falha dá 503), verificação atômica, limites de pedidos por e-mail e IP (`TRUST_PROXY` no gateway) e Google com audience e e-mail verificado (ADR-012). Testes em [`otp.service.flow.spec.ts`](../../repos/auth/src/application/auth/services/otp.service.flow.spec.ts) e [`otp.integration.spec.ts`](../../repos/auth/src/infrastructure/otp.integration.spec.ts) |
| US-24 | Feito | O `realtime` exige o JWT do `auth` no handshake do `graphql-ws` (4403 sem token válido ou quando vence); `domainEvents(scope: MINE)` entrega só eventos do próprio cliente, com dono por índice `orderId → customerId` (fail-closed) e payload por allowlist; `scope: ALL` só com `REALTIME_MONITOR_ENABLED`; limites por conexão e usuário (ADR-013). Testes em [`realtime.e2e.spec.ts`](../../repos/realtime/src/@core/realtime.e2e.spec.ts) e [`event-stream.spec.ts`](../../repos/realtime/src/application/event-stream/event-stream.spec.ts) |
| US-25 | Feito | [`RabbitmqService.publish`](../../repos/kernel/src/infrastructure/rabbitmq/rabbitmq.service.ts) persistente, com `messageId = eventId` e `mandatory`; devolução vira `UnroutableMessageError` e o outbox mantém a linha `PENDING` com backoff até `OUTBOX_UNROUTABLE_MAX_AGE_MS`. `OUTBOX_OPTIONAL_ROUTING_KEYS` para fatos sem consumidor nomeado. RabbitMQ do compose com volume. Limite: o `realtime` (`#`) mascara fila ausente no primeiro boot; provisionar a topologia fica como follow-up. `verify-dlq.sh` não rodado |
| US-26 | Feito | [`enableGracefulShutdown`](../../repos/kernel/src/infrastructure/shutdown/graceful-shutdown.ts) em todos os `main.ts` com kernel (api-gateway inline): `ShutdownCoordinator` para o consumo (cancel por tag, espera handlers em voo), drena o outbox e só então o Nest fecha HTTP/gRPC/broker/Prisma; prazo `SHUTDOWN_TIMEOUT_MS` com saída forçada; health `draining`. Validado por SIGTERM no order em container Linux; no Windows os sinais não equivalem (ver 05) |
| US-27 | Feito | [`RetentionModule`](../../repos/kernel/src/infrastructure/retention/retention.module.ts) purga em lotes com `SKIP LOCKED`: outbox `PUBLISHED` (30 dias), dedupe (14 dias), `EmailOtp` (1 dia após expirar); `FAILED` e event store nunca ([ADR-010](../adr/ADR-010-retencao-de-tabelas-de-infraestrutura.md)). A `eventTimeline` cobre só a janela da outbox. Integração com volume sintético é gate local (`OUTBOX_IT_DATABASE_URL`) |
| US-28 | Feito | Dedupe com `ON CONFLICT DO NOTHING` (desde a US-20) provado contra o Postgres em [`inbound-dedupe.integration.spec.ts`](../../repos/inventory/src/infrastructure/inbound-dedupe.integration.spec.ts) (gate local; o dedupe antigo falha com `25P02`). O agregado `Order` devolve `SagaTransition` e os handlers de saga não gravam transição ignorada; o [`SagaTransitionMonitor`](../../repos/order/src/application/saga/saga-transition-monitor.ts) loga por motivo e conta por tipo, com exposição na US-17 |
| US-29 | Feito | Saldo por `(shopId, productId)` no agregado `StockItem`; reserva tudo ou nada com `FOR UPDATE` em ordem de `productId`; confirm/release movem saldo só na transição de status; `inventory.failed` com `code`/`productId`/`requested`/`available`; ajuste pela mutation `adjustStock` (token e chave de idempotência) com `inventory.stock-adjusted`; simulação só com `INVENTORY_SIMULATE_FAILURE_RATE` (ADR-014). Testes em [`stock.integration.spec.ts`](../../repos/inventory/src/infrastructure/stock.integration.spec.ts) e [`stock-handlers.spec.ts`](../../repos/inventory/src/application/inventory/commands/stock-handlers.spec.ts) |
| US-30 | Feito | Dividida em US-30a e US-30b ([ADR-015](../adr/ADR-015-compra-do-webclient-pelo-eda.md)): o catálogo e a compra do webclient passam pelo EDA. PIX e dados pendentes do cadastro seguem no legado (US-33); saldo × cartão na US-32 |
| US-30a | Feito | Query `shopCatalog` no gateway lendo `ListShopCatalog` do inventory (categorias, dose, recipiente, ordem e teto de 500); seed com os produtos do antigo mock. O webclient carrega o catálogo pelo gateway, sem mock nem legado, com tela de erro e de loja vazia. Testes em [`catalog.integration.spec.ts`](../../repos/inventory/src/infrastructure/catalog.integration.spec.ts), [`inventory.client.spec.ts`](../../repos/api-gateway/src/infrastructure/clients/inventory.client.spec.ts) e [`map-shop-catalog.spec.ts`](../../repos/webclient/src/entities/product/lib/map-shop-catalog.spec.ts) |
| US-30b | Feito | Parte 1 (backend): ficha no `order` com itens e preço congelados, leitura pelo operador (claim `operator` do `auth`) que cria o pedido e dispara a saga, e consulta do balcão (`counterFicha`) ([ADR-016](../adr/ADR-016-ficha-no-order-e-leitura-pelo-operador.md)). Parte 2 (webclient): o checkout gera a ficha e mostra o QR com o código, acompanha a compra por `ficha(id)`, `orderById` e os eventos do próprio cliente; tela `#/balcao` para o operador (câmera com `BarcodeDetector` ou código digitado). Saíram o `create-order` legado, o `socket.io-client` e o `purchaseHistory` |
| US-32 | Feito | [ADR-017](../adr/ADR-017-saldo-e-metodo-de-pagamento-na-saga.md): a ficha congela saldo ou cartão, o `order.payment-requested` leva o método, o `payment` debita o saldo da wallet (com extrato, um débito por pedido) ou cobra o cartão escolhido, e o `walletInfo` traz o saldo real. O webclient manda o método escolhido, confere o saldo antes, mostra o método e o cartão da ficha no checkout e diz o motivo da recusa. Crédito só pelo `wallet:credit` de dev até a US-33 |
| US-33 | Parcial | Dividida em US-33a e US-33b. **US-33a feita** ([ADR-018](../adr/ADR-018-dados-do-cadastro-no-auth.md)): CPF e telefone do cliente ficam no `auth`, validados no servidor, um CPF por conta; o login diz o que falta e o webclient conclui o cadastro pelo gateway (`submitPendentData`). Falta a US-33b: recarga PIX no `payment` e a saída do legado (`axios`, `tap-api.ts`, `VITE_TAP_API_URL`) |
| US-31 | Parcial | [`docs/servicos-e-eventos.md`](../../docs/servicos-e-eventos.md), serviço `migrate` do [`compose.yaml`](../../compose.yaml) e [`.gitattributes`](../../.gitattributes). Falta rodar a skill `doc-cleanup` sobre `docs/` |
| US-14 a US-19 | Aberto | Sem US detalhada |

---

## Tier 0 — Desbloqueio

Itens pequenos o bastante para dispensar US formal. Recomendado entregar como um lote único.

| # | Item |
|---|---|
| US-01 | Remover a instrumentação de debug do `PrismaService` do `order` (`fetch` para `127.0.0.1:7729` no `onModuleInit`, com dois `$queryRaw` no catálogo do Postgres) |
| US-02 | Corrigir metadados de pacote: `repos/order/package.json` com `"name": "api-gateway"`; `start:prod` apontando para `dist/src/@core/main.js` quando o build emite `dist/@core/main.js` (order e api-gateway) |
| US-03 | Fazer `bun run test` passar nos 5 serviços Nest: `--passWithNoTests` onde não há testes, remover os `test:e2e` que apontam para `test/jest-e2e.json` inexistente, e resolver o import de `bun` em `repos/inventory/src/domain/@shared/id.ts` que quebra a suíte sob Jest |

---

## Tier 1 — O loop de feedback

| # | US | Resumo |
|---|---|---|
| US-04 | [Workspace único](./US-04-workspace-unico.md) | Bun workspaces na raiz, um lockfile, scripts agregadores. Elimina os `pnpm-lock.yaml` duplicados e destrava o consumo de pacotes internos por nome |
| US-05 | [Pipeline de CI](./US-05-pipeline-ci.md) | GitHub Actions com install/lint/typecheck/build/test. O único mecanismo que dá feedback automático a um agente sobre violação do padrão |
| US-06 | [Ambiente local reprodutível](./US-06-ambiente-local-reprodutivel.md) | Compose com Postgres e RabbitMQ, migrations coordenadas, `.env.example` completos. Sem isto, um agente não consegue verificar o que escreveu |

## Tier 2 — Fonte única de verdade

| # | US | Resumo |
|---|---|---|
| US-07 | [Kernel compartilhado](./US-07-kernel-compartilhado.md) | Extrair `@tap/kernel` com os 18 arquivos hoje byte-idênticos nos três serviços, mais os 4 que já divergiram |
| US-08 | [Contracts com codegen](./US-08-contracts-codegen.md) | Gerar os tipos gRPC a partir do `.proto` e declarar `@tap/contracts` como dependência real, eliminando as três cópias manuais |
| US-09 | [Docs reconciliados e ADRs](./US-09-docs-reconciliados-adrs.md) | Corrigir as afirmações falsas em `AGENTS.md`/`README.md` e registrar seis ADRs, incluindo a natureza temporária do schema-por-serviço |
| US-10 | [Regras do agente pós-kernel](./US-10-regras-do-agente-pos-kernel.md) | Reescrever regras e receitas para "importe o kernel" em vez de "copie do order" |
| US-31 | [Reconciliar docs, compose e backlog](./US-31-reconciliar-docs-e-compose.md) | Corrigir `servicos-e-eventos.md` (partner), o `migrate` do compose (auth/partner), ruído CRLF em `contracts` e adicionar status por US neste índice |

## Tier 3 — Corrigir as garantias

| # | US | Resumo |
|---|---|---|
| US-11 | [DLQ e retry no consumo](./US-11-dlq-e-retry-no-consumo.md) | Substituir o `nack(msg, false, false)` que descarta eventos permanentemente por cadeia de retry com backoff e dead-letter queue |
| US-12 | [Watchdog de timeout da saga](./US-12-watchdog-timeout-saga.md) | Garantir que um pedido converge para estado terminal mesmo quando um participante nunca responde, liberando o estoque reservado |
| US-13 | [Outbox multi-réplica](./US-13-outbox-multi-replica.md) | Claim com `SKIP LOCKED` + reaper + prefetch no consumo. Torna real a escalabilidade horizontal que a arquitetura promete |
| US-20 | [Idempotência e resultado incerto no pagamento](./US-20-idempotencia-e-resultado-incerto-no-pagamento.md) | `paymentId`/decisão determinísticos, porta `PaymentGateway` com verify-before-act, e `IndeterminateOutcomeError` para timeout pós-envio (adiado da US-11) |

Complementos do Tier 3, derivados da revisão de arquitetura de dez/2026:

| # | US | Resumo |
|---|---|---|
| US-25 | [Publicação durável e roteável](./US-25-publicacao-duravel-e-roteavel.md) | `persistent: true` e `mandatory` no publish; hoje a mensagem some em restart do broker ou quando não há fila ligada, e o outbox marca `PUBLISHED` |
| US-26 | [Graceful shutdown](./US-26-graceful-shutdown.md) | `enableShutdownHooks` em todos os serviços; hoje o drain do outbox e o fechamento do broker nunca rodam em SIGTERM |
| US-27 | [Retenção e purga](./US-27-retencao-e-purga-de-tabelas.md) | Outbox `PUBLISHED`, dedupe, event store e OTP crescem sem limite |
| US-28 | [Dedupe robusto e eventos fora de ordem](./US-28-dedupe-robusto-e-eventos-fora-de-ordem.md) | `ON CONFLICT DO NOTHING` em vez de capturar `P2002` na transação; log e métrica de transições ignoradas na saga |

## Tier S — Segurança pré-lançamento

Achados da revisão de dez/2026. Nenhum bloqueia o ambiente de desenvolvimento, todos bloqueiam um lançamento. A US-19 (Tier 4) continua dona de rate limiting e do PubSub externo.

| # | US | Resumo |
|---|---|---|
| US-21 | [Auth e autorização no gateway](./US-21-autenticacao-e-autorizacao-no-gateway.md) | `createOrder`, `orderById` e `eventTimeline` sem guard; `customerId` vem do cliente |
| US-22 | [Preço e catálogo autoritativos](./US-22-preco-e-catalogo-autoritativos.md) | O total do pedido usa o preço enviado pelo cliente |
| US-23 | [Segredos, OTP e Google no auth](./US-23-segredos-otp-e-google-no-auth.md) | Fallbacks de segredo, OTP fixo fora de produção, e-mail nunca enviado, Google sem checagem de audience |
| US-24 | [Auth no realtime](./US-24-autenticacao-no-realtime.md) | Subscription sem autenticação entrega todos os eventos a qualquer conexão |

## Tier 5 — Produto

| # | US | Resumo |
|---|---|---|
| US-29 | [Estoque real no inventory](./US-29-estoque-real-no-inventory.md) | Trocar o `Math.random()` por saldo, reserva atômica e ajuste de estoque |
| US-30 | [Webclient no fluxo EDA](./US-30-webclient-no-fluxo-eda.md) | O checkout real usa um backend legado; a saga só roda na página de laboratório |
| US-30a | [Catálogo da loja pelo inventory](./US-30a-catalogo-da-loja-pelo-inventory.md) | Catálogo do `inventory` pelo gateway; sai o mock |
| US-30b | [Checkout pela saga](./US-30b-checkout-pela-saga.md) | Ficha com QR; a leitura no balcão vira pedido e dispara a saga |
| US-32 | [Método de pagamento na saga](./US-32-metodo-de-pagamento-na-saga.md) | Saldo ou cartão escolhido chega ao `payment` |
| US-33 | [PIX e dados pendentes no EDA](./US-33-pix-e-dados-pendentes-no-eda.md) | Recarga PIX no `payment` e CPF/telefone no `auth`; o webclient larga o legado |

## Tier 4 — Endurecimento (ainda sem US detalhada)

| # | Item |
|---|---|
| US-14 | `strict: true` no TypeScript dos backends (hoje `strictNullChecks: false`, `noImplicitAny: false`) |
| US-15 | Validação de env com schema no bootstrap, substituindo `process.env.X ?? default` |
| US-16 | Testes de integração com testcontainers, começando pela saga ponta a ponta, e thresholds de cobertura |
| US-17 | Observabilidade: popular `metadata.traceId` (hoje existe no tipo e nunca é preenchido), propagação OpenTelemetry e logging estruturado |
| US-18 | Git hooks (lint-staged, commitlint) — conveniência de latência, depois que o CI for o gate |
| US-19 | Para o lançamento: auth e rate limiting no `api-gateway`, PubSub externo no `realtime`, separação física dos bancos por serviço |

---

## Grafo de dependências

```
Tier 0 (US-01, US-02, US-03)
   └─> US-04 (workspace)
         ├─> US-05 (CI)
         ├─> US-07 (kernel) ──┐
         └─> US-08 (contracts)┤
                              ├─> US-09 (docs/ADRs) ──> US-10 (regras)
US-06 (compose) ──────────────┤
                              └─> US-11 (DLQ) ──> US-12 (watchdog)
                              │                 └─> US-20 (idempotência payment)
                              └─> US-13 (outbox multi-réplica)
```

Dependências das US de dez/2026:

```
US-21 (auth gateway) ──┬─> US-22 (preço/catálogo) ──┬─> US-29 (estoque)
                       │                            └─> US-30 (webclient no EDA)
                       └─> US-24 (auth realtime) <── US-23 (segredos/JWT)
US-25, US-26, US-28 ── independentes, todas mexem no kernel: entregar em sequência
US-27 ──> usa o claim da US-13
US-31 ── independente
```

Observações sobre a ordem:

- **Tier S antes de qualquer exposição pública**, em especial US-21 e US-23.
- **US-25, US-26 e US-28 tocam o `RabbitmqService` e o dedupe do kernel**; fazê-las em sequência evita conflitos.

- **US-06 é independente** e pode ser feita em paralelo com US-04/US-05. Ela é pré-requisito prático de US-07, US-11, US-12 e US-13, porque todas exigem verificação ponta a ponta.
- **US-07 antes de US-11/US-12/US-13** é deliberado: as três corrigem código que hoje vive em três cópias idênticas. Fazê-las antes custa 3x e cria mais oportunidade de drift.
- **US-11 antes de US-12**: com o descarte silencioso ainda ativo, o watchdog vira o mecanismo principal de recuperação e mascara o bug real.
- **US-20 depois de US-11**: o retry do consumer de payment só exige idempotência/resultado incerto quando a reentrega é real; a US-11 entregou a política `fast` e deixou o restante aqui.
- **US-07 e US-08 na mesma janela** evita mover os mesmos imports duas vezes.

## Como delegar

Entregar o arquivo da US ao agente e pedir um plano de execução. As seções "Notas técnicas" contêm decisões deliberadamente em aberto (marcadas como "decidir no plano") — são os pontos onde a escolha depende de investigação que o executor deve fazer, não de preferência arbitrária.

Os únicos itens que realmente exigem plano escrito antes da execução são **US-07** e **US-08**, por tocarem todos os repositórios e serem sensíveis à ordem.
