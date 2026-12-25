# Operation + Bar — continuidade da implementação

Última verificação local de código em **2026-12-25**. As evidências incluem mudanças presentes no workspace.

## Ponto de continuidade

**Passos 4, 5 e 6 integrados em `develop`.** A Operation seleciona seu Seller vinculado. O comando interno `ActivateBarForCharging(barId)` valida a aptidão desse Seller por gRPC em `payment` e grava a primeira ativação com evento e outbox. A homologação positiva depende de um Seller ativo da plataforma no sandbox.

P-04 e a gestão de Workers já vieram de `feat/manage-workers`. O próximo incremento é o Passo 7, consultas e autorização operacional reutilizável.

Conforme o ADR-009, itens 30–34, o backoffice administrativo externo guarda a confirmação e aciona o receptor. A homologação do [cadastro na IO Pay](../payment/plano-integracao-iopay.md) e a integração com o coordenador continuam pendentes.

Este arquivo registra evidências de andamento. As fontes de requisitos continuam sendo o [packet](./operation-bar.packet.md), o [modelo aprovado](./operation-bar-domain-model.md) e o [passo selecionado do plano](./operation-bar-implementation-plan.md), com as decisões do [ADR-009](../adr/ADR-009-partner-operation-bar.md).

## Evidências por incremento

Os caminhos abaixo são relativos à raiz do monorepo.

| Incremento | Evidência encontrada | Situação verificada |
| --- | --- | --- |
| 0 — arquitetura | `docs/adr/ADR-009-partner-operation-bar.md` | ADR aceito; contratos P-01 a P-05 registrados. |
| 1 — scaffold | `repos/partner/src/infrastructure/infrastructure.module.ts`, `repos/partner/prisma/migrations/20260825010000_init_partner_infrastructure/migration.sql` | Serviço e wiring do kernel presentes; testes estruturais passaram. Startup e gates completos aguardam revalidação. |
| 2 — domínio puro | `repos/partner/src/domain/model/operation.aggregate.ts`, `bar.aggregate.ts` e respectivos `.spec.ts` | Seleção inicial de Seller, ativação, roster e autorização presentes no domínio; suíte local passou. |
| P-01 — Partner persistido | `repos/partner/src/application/partner/commands/provision-partner.handler.ts`, `repos/partner/src/infrastructure/repositories/partner-prisma.directory.ts` | Provisionamento e consulta persistidos; concorrência corrigida e verificada com PostgreSQL/CLS reais. Aprovações iguais retornam a identidade vencedora; subjects diferentes recebem conflito de aplicação. ADR-009, itens 19–24. |
| 3 — criação | `repos/partner/src/application/operation/commands/create-establishment.handler.ts`, `repos/partner/src/application/bar/commands/create-bar.handler.ts`, migration `20260902010000_add_operation_and_bar` | Handlers transacionais, repositories e constraints presentes. Nove cenários de criação passaram com PostgreSQL/CLS reais em 2026-09-09; após a correção de P-01, os 14 testes de fundação/criação e os gates locais de partner passaram. |
| P-02 — receptor da relação | `provision-partner-seller.handler.ts`, `partner-seller-prisma.repository.ts`, `partner-seller-prisma.directory.ts`, migration `20260909010000_add_partner_seller_relation` | Recepção idempotente e consulta por par revalidadas em 6 testes PostgreSQL/CLS. |
| P-02 produtor | `repos/payment/src/application/seller/commands/register-seller.handler.ts`, `seller-prisma.repository.ts`, `iopay-seller-registration.gateway.ts`, migration `20261225153000_register_seller` | Cadastro e reconhecimento implementados. Sete testes com PostgreSQL/CLS reais e dez testes de perfil e adapter com HTTP simulado. |
| 4 — seleção | `repos/partner/src/application/operation/commands/select-operation-seller.handler.ts`, `operation-prisma.repository.ts`, `test/select-operation-seller.integration.spec.ts` | Comando interno registrado. Idempotência, concorrência, gravação atômica e preservação dos Bars verificadas em PostgreSQL. |
| P-03 — resolução | `repos/contracts/proto/payment/v1/payment.proto`, `repos/payment/src/application/seller/queries/resolve-seller.handler.ts`, `repos/payment/test/seller-resolution.integration.spec.ts` | Servidor e contrato verificados por gRPC com PostgreSQL real e HTTP simulado. Consultas PF/PJ pendentes verificadas no sandbox. |
| 5 — ativação | [Handler](../../repos/partner/src/application/bar/commands/activate-bar-for-charging.handler.ts), [cliente de payment](../../repos/partner/src/infrastructure/clients/payment-seller-resolution.grpc-client.ts), [integração](../../repos/partner/test/activate-bar-for-charging.integration.spec.ts) | Bar, stream e outbox atômicos. Concorrência, rollback e respostas de payment verificados com gRPC local, PostgreSQL e CLS. |
| P-04 → 6 — identidade e roster | `repos/contracts/proto/auth/v1/auth.proto`, `repos/partner/src/infrastructure/repositories/operation.mapper.ts`, `repos/partner/test/worker-roster.integration.spec.ts` | `AuthSubjectExists`, adapter gRPC, persistência e comandos de roster implementados. O teste de concorrência usa o comando de seleção do Passo 4. |
| 7–9 — queries, transporte e fechamento | `repos/partner/src/infrastructure/entrypoint/entrypoint.module.ts` | Entrypoint vazio. Queries, gRPC/BFF e cenário E2E permanecem incrementos futuros; P-05 será exigido para a fronteira pública. |

## Próxima ação e dependências

1. Implementar as consultas e a autorização operacional reutilizável do Passo 7 conforme o [plano](./operation-bar-implementation-plan.md). Manter a exposição pública no Passo 8.
2. Para fechar a homologação de P-02, validar a criação e a busca por documento de um mesmo Seller no sandbox e, quando o transporte estiver disponível, o fluxo coordenado pelo backoffice. O [registro das consultas de sandbox](../payment/plano-integracao-iopay.md#resultados-do-sandbox-da-tap) documenta autenticação, permissão anunciada pela API e conferência de origem. Só a confirmação persistida autoriza o vínculo. Se o vínculo falhar, repetir apenas a chamada ao receptor.
3. Homologar P-03 e o Passo 5 com um Seller ativo vinculado à plataforma de sandbox. Seguir o [roteiro do Passo 5](../payment/plano-integracao-iopay.md#passo-5-implementado-em-partner--ativação-do-bar) sem cobrança.

## Rastreabilidade relevante

| Regras | Evidência atual / próxima entrega |
| --- | --- |
| R-001, R-115 | `partner-prisma.directory.ts` consulta Partner; `create-establishment.handler.ts` exige existência. Testes dos respectivos handlers/directory passaram. |
| R-010, R-021, R-071 | `create-establishment.handler.ts` coordena Operation e primeiro Bar; `create-bar.handler.ts` acrescenta Bar ao owner existente. Atomicidade real comprovada em `repos/partner/test/partner-foundation.integration.spec.ts`, com PostgreSQL e ClsPluginTransactional reais na chamada de fechamento do Passo 3. |
| R-110 | Handler verifica nome por Partner; `repos/partner/prisma/schema.prisma` declara unique `(partnerId, name)`; testes de handler e contrato de persistência passaram. |
| R-005, R-008, R-111 | Relação `1:N` e consulta por par em `partner-seller.integration.spec.ts`. Seleção inicial e concorrência em `operation.aggregate.spec.ts`, `select-operation-seller.handler.spec.ts` e `select-operation-seller.integration.spec.ts`. |
| R-006, R-007, R-022 | `seller-profile.ts` valida PF/PJ. O adapter verifica MCC e descritor. `Seller.taxpayerId` é único. O cadastro fiscal permanece em payment e não cria Operation nem Store. |
| R-059, R-113 | A seleção preserva os Bars inativos. A ativação exige a confirmação do mesmo Seller por `ResolveSeller` e a revalidação local sob bloqueio. |
| R-111, R-116, R-023, R-070 | A única fonte é a Operation dona do Bar. Nenhum Seller no Bar, horário de funcionamento ou verificação de Ticket. |
| R-080, R-081, R-085, R-117 | Escopo, roles e transições em `operation.aggregate.spec.ts`. Persistência e identidade externa em `worker-roster.integration.spec.ts` e `auth-subject.integration.spec.ts`. |
| R-090, R-091 | Identidade permanece em auth. Payment registra e resolve o Seller. O contrato gRPC de resolução devolve apenas `sellerId`. |

## Validações da verificação anterior (2026-09-08)

- Comando: `bun run --cwd repos/partner test`.
- Resultado: **76 passaram, 13 pulados, 0 falhas**, 302 assertions, 19 arquivos, Bun 1.2.7.
- Os 13 cenários pulados estão em `repos/partner/test/partner-foundation.integration.spec.ts`; a execução depende de `PARTNER_TEST_ADMIN_DATABASE_URL`.
- Na verificação anterior, o runner usava banco fixo e limpeza destrutiva. A chamada de fechamento do Passo 3 substituiu esse procedimento por banco exclusivo aleatório preservado para inspeção; o runner exige `PARTNER_TEST_ADMIN_DATABASE_URL`.
- Lint, typecheck, build, validação Prisma, formatação e gates raiz ficam para revalidação do fechamento da etapa. Esta inspeção entrega documentação de continuidade.

## Cuidados para o próximo agente

- Conferir o estado do Git e preservar as alterações locais antes de editar.
- Ler integralmente o docset canônico antes de gerar código backend.
- Preservar a atualização condicional de `sellerId` e as gravações de Worker por vínculo, sem sobrescrever o roster (R-117).
- Manter a transação compartilhada e o mesmo `eventId` no event store e na outbox.
- Os trechos de contexto inicial do plano/ADR descrevem o momento anterior ao scaffold; usar as evidências deste registro para o andamento, mantendo os documentos aprovados como fonte do modelo.
- Ao encerrar cada chamada, atualizar data, passo executado, arquivos, regras rastreáveis, testes e resultados, pressupostos, dependências e próximo incremento. Registrar gates como concluídos quando houver evidência correspondente.

## Registro da chamada anterior (2026-09-08)

Pedido atendido: conferir a hipótese de P-04 e criar continuidade para os próximos agentes. Resultado: posição identificada após o Passo 3, com P-02 como próxima dependência e P-04 reservado ao roster.

Alterações: este registro e referências no plano e no `AGENTS.md`. A chamada acrescenta rastreabilidade documental; as implementações de negócio permanecem no estado inspecionado. Testes adicionados/alterados: nenhum; foi executada a suíte existente.

## Registro desta chamada — 2026-09-09, P-02 receptor interno

### Arquivos alterados/adicionados

- `docs/adr/ADR-009-partner-operation-bar.md`: decisão aprovada e contrato do coordenador/receptor.
- `docs/partner/operation-bar-implementation-plan.md`: incremento P-02 explícito.
- `docs/partner/operation-bar-progress.md`: andamento e evidências desta chamada.
- `repos/partner/prisma/schema.prisma`: relação `PartnerSeller` com chave composta e FK.
- `repos/partner/prisma/migrations/20260909010000_add_partner_seller_relation/migration.sql`: tabela no schema partner.
- `repos/partner/src/domain/repositories/partner-seller.repository.ts`: porta de escrita confirmada.
- `repos/partner/src/application/partner/commands/provision-partner-seller.handler.ts`: recepção interna transacional, validação e retorno do par.
- `repos/partner/src/application/partner/commands/provision-partner-seller.handler.spec.ts`: 4 testes de fronteira e propagação de falhas.
- `repos/partner/src/application/partner/partner.module.ts`: registro do handler.
- `repos/partner/src/infrastructure/repositories/partner-seller-prisma.repository.ts`: inserção atômica idempotente.
- `repos/partner/src/infrastructure/repositories/partner-seller-prisma.directory.ts`: consulta por par na transação CLS.
- `repos/partner/src/infrastructure/repositories/partner-seller-prisma.spec.ts`: 3 testes de adapters.
- `repos/partner/src/infrastructure/infrastructure.module.ts`: providers, aliases e exports.
- `repos/partner/src/infrastructure/infrastructure.module.spec.ts`: verificação dos aliases adicionados.
- `repos/partner/test/partner-seller.integration.spec.ts`: 6 testes com PostgreSQL e CLS reais.

### Rastreabilidade e pressupostos

- R-005/R-111: chave composta permite vários Sellers por Partner; teste de cardinalidade e concorrência em PostgreSQL.
- R-008/R-111: `contains` consulta o par persistido; testes de isolamento, ausência e Partner obrigatório. A seleção na Operation pertence ao Passo 4.
- R-022/R-091: schema e teste de shape persistem somente IDs e timestamp da relação; Seller financeiro permanece em payment.
- O command interno recebe uma confirmação do coordenador confiável, como ocorre com a aprovação em P-01. `confirmationId` referencia a evidência persistente mantida pelo coordenador.
- Escolha técnica: o par é a chave de idempotência e a primeira confirmação/timestamp são preservados, inclusive quando uma repetição carrega outra referência de confirmação.
- A implementação exercita o receptor local; o produtor da confirmação em onboarding/payment e seu transporte autenticado ainda precisam de evidência de integração.
- Próximas entregas: integração real de P-02; Passo 4 seleção; P-03/Passo 5 resolução/ativação; Passo 8 transporte.

### Validações

- `bun run --cwd repos/partner test`: **83 passaram, 19 pulados, 0 falhas** (333 assertions). Os 19 pulados são 13 cenários anteriores e os 6 cenários P-02 executados separadamente.
- `PARTNER_SELLER_TEST_ADMIN_DATABASE_URL` + `bun test ./test/partner-seller.integration.spec.ts`, no diretório partner: **6 passaram, 0 falhas**, 26 assertions. Migrations aplicadas em banco novo; testes usam o `ClsPluginTransactional` real. Cobrem cardinalidade, isolamento, repetição/concorrência, FK, rollback, retry após falha e statement timeout real.
- Partner: lint, typecheck, build, Prisma validate e format:check passaram durante a execução.
- `bun run test` na raiz passou; cenários condicionados a banco seguem o resultado acima.
- `bun run format:check` na raiz encontrou pendência em `repos/order/src/application/saga/saga.module.ts`, arquivo preservado nesta etapa.
- `bun run lint` na raiz encontrou a mesma pendência de formatação em `repos/order/src/application/saga/saga.module.ts:42`.
- `bun run typecheck` na raiz encontrou TS1378 em `repos/kernel/src/infrastructure/rabbitmq/rabbitmq.service.spec.ts:107–109` (top-level await e configuração de module). O arquivo permanece no estado anterior a esta etapa.
- `bun run build` na raiz compilou kernel, contracts e todos os serviços backend, incluindo partner; parou em `repos/webclient/tsconfig.app.json:12` com TS5101 (`baseUrl` depreciado na versão instalada de TypeScript). A configuração do frontend permanece no estado anterior a esta etapa.

Ambiente: PostgreSQL 16 em container exclusivo `tap-p02-tests-20260909`, criado
para esta validação e parado ao terminar. A execução final preservou o banco
`tap_p02_5812c1bd343c4c549019a3f892ffec9f` para inspeção. O teste novo sempre cria
um banco com nome aleatório e o preserva. O runner de fundação foi atualizado
na chamada posterior do Passo 3, conforme o registro abaixo. A migration de P-02 foi aplicada
somente aos bancos exclusivos de teste desta chamada.


## Registro desta chamada — 2026-09-09, verificação do Passo 3

Etapa assumida a partir da próxima ação registrada: fechamento do Passo 3.
O contrato de implementação foi apresentado antes da inspeção de código e das
alterações. Packet, modelo aprovado e requisitos do passo foram preservados.

### Arquivos alterados

- `repos/partner/test/partner-foundation.integration.spec.ts`: ClsModule e
  ClsPluginTransactional reais, banco aleatório por execução, captura de erros
  após encerramento da transação e espera de todas as chamadas concorrentes.
  Acrescentado teste de igualdade exata de nome; ampliadas asserções de
  reidratação, estado inicial e eventos cadastrais. A corrida de nome agora
  sincroniza quatro consultas que observam o nome disponível e verifica P2002
  nas três escritas que perdem a disputa pela constraint.
- `repos/partner/test/run-partner-integration.ts`: exige configuração explícita
  do banco administrativo e preserva o banco exclusivo gerado pela suíte.
- `docs/partner/operation-bar-progress.md`: resultados e conflito do pré-requisito.

### Rastreabilidade

| Regras | Código existente verificado | Evidência de teste |
| --- | --- | --- |
| R-010/R-011/R-021/R-071 | `create-establishment.handler.ts`, `create-bar.handler.ts`, repositories Operation/Bar | criação com primeiro Bar, reidratação, rollback após salvar Bar e inclusão de Bar adicional; identidades distintas e cardinalidades verificadas |
| R-110 | `existsByPartnerAndName`, unique `Operation_partnerId_name_key` | nome repetido, mesmo nome entre Partners distintos, quatro transações disputando nome e novo teste de igualdade exata |
| R-115 | `PartnerPrismaDirectory.exists`, `CreateEstablishmentHandler` | Partner persistido aceito e Partner ausente preserva estado vazio |
| R-020/R-072 | `OperationKind`, `CreateEstablishmentCommand` | teste unitário existente de shape do command; teste de banco confirma ESTABLISHMENT |
| R-024/R-100 | factories de criação com UUIDs | fixtures com identidades dinâmicas; operações e Bars persistidos são consultados pelos IDs retornados |

### Conflito identificado e limite de aceite

O contrato P-01 (ADR-009, item 23) exige retorno idempotente para chamadas
concorrentes da mesma aprovação e subject. `PartnerPrismaRepository.save`
usa `upsert` com `update: {}`; o teste real revelou P2002 na disputa de
`onboardingApprovalId`. Na execução final, três de quatro chamadas retornaram
sucesso. A mesma falha apareceu na execução anterior desta chamada.

A correção de produção pertence a P-01. A suíte conserva a expectativa de
quatro sucessos, permitindo verificar a correção futura. A etapa atual
comprova os comportamentos de criação do Passo 3; o fechamento global dos
pré-requisitos continua pendente desse conflito.

### Resultados

- PostgreSQL 16, Bun 1.2.7, Prisma 7.9.1: `test:integration` executou **13
  testes aprovados e 1 falha**, 56 assertions. Os **9 cenários do Passo 3
  passaram**; a falha pertence à idempotência concorrente de P-01.
- Migrations aplicadas em banco novo pela suíte.
- `bun run test` em partner: **83 passaram, 20 pulados, 0 falhas**, 333
  assertions. Os testes condicionados ao banco são executados separadamente.
- Partner: lint, typecheck, build, Prisma validate e format:check passaram.
  O typecheck apontou inicialmente o literal de enum em uma asserção nova;
  a asserção passou a usar o enum de domínio e a verificação passou.

Ambiente desta chamada: container exclusivo `tap-step3-tests-20260909`;
banco da execução final `tap_step3_e8c475fc06d941b3bf51e662fb5a4c63`, preservado.
O container foi parado ao terminar a verificação.
Pressuposto: Partner provisionado pelo caso de uso interno aprovado de P-01.
Integração P-02 e implementação do Passo 4 seguem como incrementos próprios.


## Registro desta chamada — 2026-09-09, correção concorrente de P-01

Etapa autorizada: corrigir a idempotência concorrente de provisionamento de
Partner, conforme ADR-009, item 23. O contrato de implementação foi apresentado
antes da inspeção e alteração. O conflito registrado na chamada anterior está
resolvido pelos resultados abaixo.

### Arquivos alterados e rastreabilidade

- `repos/partner/src/infrastructure/repositories/partner-prisma.repository.ts`:
  `save` usa `createMany` com `skipDuplicates`, seguido de `findUniqueOrThrow`
  pela aprovação na mesma transação CLS. A inserção preserva a primeira linha
  e a consulta retorna sua identidade ao handler existente.
- `repos/partner/src/infrastructure/repositories/partner-prisma.repository.spec.ts`:
  teste atualizado para verificar reidratação da linha vencedora pela aprovação.
- `repos/partner/test/partner-foundation.integration.spec.ts`: cenários de
  concorrência sincronizam as consultas iniciais antes das escritas. Quatro
  chamadas iguais recebem o mesmo Partner; dois subjects diferentes disputam
  uma aprovação e o perdedor recebe `ConflictException`. Repetições posteriores
  preservam identidade, subject, aprovação e timestamps.
- `docs/partner/operation-bar-progress.md`: fechamento da correção e atualização
  da próxima ação.

R-001/R-115: a identidade de negócio persistida continua sendo a fonte de
existência de Partner; testes de provisionamento, directory e criação verificam
esse caminho. R-110: o Partner estável continua proprietário das Operations;
os cenários de criação por Partner passaram. A semântica exata da idempotência
é a decisão técnica do ADR-009, item 23, verificada pelos dois testes concorrentes
e pela repetição posterior. A regra de conflito continua em
`ProvisionPartnerHandler.assertSameSubject`.

### Validações e pressupostos

- `bun run test:integration` com PostgreSQL 16/CLS reais: **14 passaram, 0
  falhas**, 67 assertions; migrations aplicadas em banco novo.
- `bun run test` em partner: **83 passaram, 20 pulados, 0 falhas**, 334
  assertions. Os 14 cenários de fundação foram executados separadamente acima;
  os seis cenários de P-02 mantêm a evidência da chamada correspondente.
- Partner: lint, typecheck, Prisma validate, format:check e build passaram.
- Usa o isolamento padrão PostgreSQL READ COMMITTED do ambiente atual. A
  consulta posterior à inserção lê a aprovação vencedora após o commit da
  transação concorrente. O handler compartilha a transação com o repository.
- Banco preservado: `tap_step3_1c8cc10f258e46f19339ee593a8a5304`, no container
  exclusivo de testes `tap-step3-tests-20260909`, parado ao encerrar a chamada.

O incremento conclui a correção local de P-01 e resolve a pendência de validação
do Passo 3. A integração de produção P-02 continua como próxima etapa; o
Passo 4 acompanha seu fechamento. Transporte público pertence ao Passo 8.

## Registro desta chamada — 2026-09-09, gate de execução de P-02

### Seleção e resultado

Incremento candidato: integração de produção de P-02, por ser a próxima ação
registrada. A leitura do packet, modelo, plano, progresso, ADRs e docset canônico
identificou requisitos insuficientes para implementar seu produtor. O contrato
de verificação foi apresentado antes de inspecionar implementação. Nenhum passo
novo foi implementado ou marcado completo; o receptor local permanece entregue
com a evidência histórica já registrada.

### Estado inspecionado e rastreabilidade

- `git status --short --untracked-files=normal` confirmou trabalho local amplo,
  inclusive `repos/partner/` e `docs/partner/` untracked, além de alterações em
  payment, contracts, kernel, gateway e frontend. O trabalho existente foi preservado.
- `provision-partner-seller.handler.ts` exige Partner persistido, recebe os três
  IDs e chama a porta de escrita dentro de `@Transactional()` (R-008/R-091).
- `partner-seller-prisma.repository.ts` usa `createMany/skipDuplicates`;
  `partner-seller-prisma.directory.ts` consulta o par exato via CLS. O schema
  partner contém chave composta e FK para Partner (R-005/R-008/R-111).
- R-022/R-091: a relação contém referências e timestamp. O schema de payment
  contém Payment, wallet/cartões e infraestrutura; não contém model Seller.
  `repos/contracts/proto/payment/v1/payment.proto` oferece somente RPCs de
  wallet/cartões; não oferece criação/validação do Seller para um Partner.
- Busca por `ProvisionPartnerSeller`, `confirmationId`, `class Seller`,
  `model Seller` e `Onboarding` em fontes TS/proto/Prisma de `repos/`, excluindo
  generated, encontrou receptor, registro do handler e testes, sem produtor de
  confirmação de onboarding. Esse resultado tem o escopo do monorepo inspecionado;
  não afirma ausência de um backoffice externo.
- Não foi encontrada contradição do receptor com o modelo aprovado nos pontos
  inspecionados. A lacuna está na especificação e implementação da dependência
  produtora de P-02; P-03 também depende da fundação de Seller.

### Validação desta chamada

- Em `repos/partner`: `bun test ./src/application/partner/commands/provision-partner-seller.handler.spec.ts ./src/infrastructure/repositories/partner-seller-prisma.spec.ts`:
  **7 passaram, 0 falhas, 28 assertions**, Bun 1.2.7.
- São testes com doubles: verificam encaminhamento dos IDs, Partner obrigatório,
  consulta por par, escrita idempotente solicitada ao adapter e propagação de
  erros técnicos. Não comprovam confirmação de payment nem integração real.
- Nenhum teste adicionado ou alterado. PostgreSQL/CLS não foi reexecutado;
  a suíte correspondente requer `PARTNER_SELLER_TEST_ADMIN_DATABASE_URL` e banco
  administrativo que permita criar banco exclusivo. Mantida a evidência histórica
  dos seis cenários, sem estendê-la ao produtor.
- Integração coordenador/payment não executável enquanto faltam os componentes
  e o contrato aprovado. Lint, typecheck, build e gates raiz não reexecutados:
  esta chamada alterou somente documentação.
- Duas leituras iniciais usaram caminho relativo à raiz com cwd em partner e
  falharam por caminho inexistente; foram repetidas corretamente na raiz.

### Arquivo alterado, decisões pendentes e próximo incremento

Somente `docs/partner/operation-bar-progress.md` foi alterado nesta chamada.
Pressuposto mantido: a ordem da próxima ação registrada continua válida; a
conclusão local do receptor não autoriza antecipar o Passo 4 neste pedido.

A decisão necessária é: qual componente executa o coordenador e guarda a
evidência, e qual fluxo/contrato de payment confirma o Seller para aquele Partner
(criação ou validação de cadastro existente, fonte dos dados e critério de
confirmação). O detalhamento deve cobrir persistência da evidência e retomada
idempotente, mantendo a identidade do par e os erros transitórios separados de
negação. O BFF permanece transporte fino conforme ADR-006.

Próxima ação: esclarecer essas decisões com o usuário, registrá-las no ADR-009
e em um incremento executável do plano pertencente à integração de P-02.
Depois de sua entrega/verificação, executar somente o Passo 4. Resolução e
ativação permanecem em P-03/Passo 5, identidade/roster em P-04/Passo 6 e transporte
autenticado em Passo 8. Nenhum requisito dessas etapas foi inferido nesta chamada.

## Registro desta chamada — 2026-10-12, especificação do produtor de P-02

O usuário confirmou o desenho proposto: o mesmo backoffice que aprova o Partner
conduz o vínculo com o Seller; payment confirma o cadastro e devolve `sellerId`;
partner só grava o par depois dessa confirmação. Aptidão para cobrança não faz
parte deste passo.

### Arquivos alterados

- `docs/adr/ADR-009-partner-operation-bar.md`: itens 30–34, ajuste do item 25
  e do item 29, e alternativas rejeitadas do produtor.
- `docs/partner/operation-bar-implementation-plan.md`: Passo P-02 produtor na
  ordem de execução e dependência explícita do Passo 4.
- `docs/partner/operation-bar-progress.md`: ponto de continuidade, evidências
  e próxima ação.

### Decisão registrada

- Coordenador e evidência: backoffice administrativo, externo a este monorepo.
- Origem dos dados: o backoffice pede o cadastro e já tem o `partnerId`; o
  payload fiscal/bancário fica em payment. O formato IOPay será detalhado
  quando a fundação de Seller for implementada.
- Critério de confirmação: `sellerId` de cadastro criado ou reconhecido.
- Erros: negação não chama partner; falha transitória é repetida pelo
  backoffice; a mesma confirmação devolve o mesmo `sellerId`.
- Gateway permanece transporte fino, exposto no Passo 8.

Nenhum código de produção foi alterado. Testes não foram reexecutados. A
próxima implementação é somente o Passo P-02 produtor.

## 2026-12-25 — P-04 e Passo 6 concluídos em `feat/manage-workers`

Base inspecionada em `48342ad`. O Passo 2 já fornecia Worker dentro de
Operation, matriz de autorização, transições, eventos v1 e portas. O Passo 3
já persistia Operation e Bar com CLS. Do Passo 4, esta base contém
`selectInitialSeller`, o evento e a escrita de `sellerId` pelo repositório.
Não há `SelectOperationSellerHandler` nem argumento `expectedSellerId` nesta
revisão. A evidência de concorrência abaixo cobre a escrita disponível.

### Entregas e decisões

- **P-04, R-080, R-090 e R-117.** `tap.auth.v1.AuthService/AuthSubjectExists`
  recebe apenas `string auth_subject_id` e devolve `optional bool exists`.
  Auth valida a representação canônica de `String(User.id)` usada em `sub`
  e consulta somente o ID em PostgreSQL. A presença explícita do booleano
  distingue uma resposta incompleta de `false`. O cliente usa o descritor
  gerado de `@tap/contracts` e `@grpc/grpc-js`, dependências já usadas no
  monorepo, para enviar uma tentativa com deadline nativo. Configuração por
  `AUTH_GRPC_URL` e `AUTH_GRPC_DEADLINE_MS`, padrões `localhost:50053` e
  `5000`. Só `false` ou `NOT_FOUND` confirmam ausência. `INVALID_ARGUMENT`
  rejeita o ID. `UNAVAILABLE`, `DEADLINE_EXCEEDED` e resposta incompleta
  falham sem cadastro. Auth continua síncrono, sem outbox.
- **R-080, R-082, R-084 e R-117.** `OperationWorker` guarda ID do vínculo,
  `operationId` com FK e índice, subject opaco, role, acesso e timestamps.
  Não há referência a Bar ou unicidade do subject. O Partner não entra no
  roster automaticamente. A leitura por ID ou por Partner reidrata os Workers
  pelo agregado. `AddWorkerToRoster` cria o vínculo `INACTIVE` após consultar
  auth. `ChangeWorkerRole` preserva identidade e acesso. Ambos são silenciosos.
- **R-057, R-058, R-081, R-083, R-085 e R-092.** Aplicam-se as permissões
  fechadas de READER, MOUNTER, CASHIER, MANAGER e DOORMAN somente quando
  ativos. Promoter é inválido. Venda, Ficha, montagem e Ticketing permanecem
  fora do estado e dos eventos do roster.
- **R-080 e R-117.** `ActivateWorkerOperationalAccess` e
  `DeactivateWorkerOperationalAccess` publicam respectivamente
  `operation.worker-access-activated` e `operation.worker-access-deactivated`
  v1 apenas na transição efetiva. O `DomainEventPublisher` do kernel mantém
  o `eventId` em `PartnerDomainEvent` e `MessageOutbox`, com producer
  `partner-service`. Escrita e publicação usam a mesma transação Prisma/CLS
  via `@Transactional()`. A repetição não escreve nem gera correlação.
- **Concorrência.** Alterações de role e acesso bloqueiam a linha de Operation
  com `SELECT ... FOR UPDATE` antes de carregar o roster. Esse lock também
  coordena a versão do stream com o UPDATE de Seller. O cadastro insere apenas
  o vínculo novo sem manter esse lock durante a RPC. As alterações escrevem
  somente o atributo afetado, filtrado por Worker e Operation. A escrita de
  Seller permanece separada.

### Arquivos alterados e adicionados

- `repos/contracts/` — `proto/auth/v1/auth.proto`, `src/generated/auth/v1/auth.ts`
  via gerador e `src/auth-subject.spec.ts`. Contratos de order e payment preservados.
- `repos/auth/` — `src/application/application.module.ts`,
  `src/application/auth/queries/auth-subject-exists.handler{,.spec}.ts`,
  `src/domain/repositories/user.repository.ts`,
  `src/infrastructure/repositories/user-prisma.repository.ts`,
  `src/infrastructure/entrypoint/auth.grpc-controller.ts`,
  `src/infrastructure/filters/grpc-exception.filter.ts` e
  `test/auth-subject.integration.spec.ts`.
- `repos/partner/` — `package.json`, `.env.example`, `prisma/schema.prisma` e
  `prisma/migrations/20261225010000_add_operation_worker_roster/migration.sql`.
  Na raiz, `bun.lock` e este registro.
- `repos/partner/src/domain/` — `model/operation.aggregate{,.spec}.ts` e
  `repositories/operation.repository.ts`.
- `repos/partner/src/application/operation/` — `operation.module.ts`,
  `worker-roster.ts`, `commands/{add-worker-to-roster,change-worker-role,activate-worker-operational-access,deactivate-worker-operational-access}.handler.ts`,
  `commands/worker-roster.handlers.spec.ts` e os doubles de OperationRepository em
  `commands/create-establishment.handler.spec.ts` e
  `../bar/commands/create-bar.handler.spec.ts`.
- `repos/partner/src/infrastructure/` — `infrastructure.module.ts`,
  `clients/auth-worker-identity.grpc-client.ts`,
  `repositories/operation.mapper{,.spec}.ts` e
  `repositories/operation-prisma.repository{,.spec}.ts`.
- `repos/partner/test/` — `failure-of.ts`, `worker-identity-server.ts`,
  `worker-identity.integration.spec.ts` e `worker-roster.integration.spec.ts`.

### Validações

- Bun 1.3.12, Node 20.20.2, Prisma 7.9.1 e PostgreSQL 18.3 exclusivo em
  `127.0.0.1:55746`. Cada suíte aplicou `prisma migrate deploy` em banco novo,
  sem reset. `prisma migrate diff` entre o banco de roster e o schema de
  partner não encontrou diferenças.
- Passaram `bun run prisma:generate`, `bun run contracts:generate` com
  protoc 37.0 da base, `bun run kernel:build`,
  `bun run --cwd repos/contracts build`, `bun run prisma:validate`,
  `bun run typecheck`, `bun run build` e `bun run test`.
- A execução da raiz com `AUTH_TEST_ADMIN_DATABASE_URL`,
  `ROSTER_TEST_ADMIN_DATABASE_URL`, `PARTNER_TEST_ADMIN_DATABASE_URL` e
  `PARTNER_SELLER_TEST_ADMIN_DATABASE_URL` teve **224 aprovações, zero falhas
  e zero pulados**. Foram 16 em auth, 119 em partner, 2 em contracts, 27 no
  kernel, 22 em order, 33 em payment e 5 em inventory. Gateway e realtime
  não localizaram testes.
- Auth exercitou o controller Nest por gRPC contra PostgreSQL. Partner usou
  um servidor gRPC de teste em porta efêmera para controlar respostas e
  falhas, inclusive timeout real. Oito cenários de roster usaram CommandBus,
  Prisma, CLS e publisher reais, com o despacho ao broker desligado.
  Cobrem FK, múltiplos vínculos, autorização, isolamento, idempotência,
  concorrência em ambos os sentidos e com Seller, payloads e rollback
  integral após falha injetada depois do enqueue.
- Uma verificação adicional com os dois serviços em processos separados
  usou o cliente real de partner e o servidor real de auth, nos bancos
  `tap_roster_d2211308c29b4ba19820a3e6603c6697` e
  `tap_auth_67c50fb6870c471db2de402923fa33b8`. ID inválido e ausente foram
  recusados. Três ativações simultâneas do CASHIER confirmado deixaram um
  único evento e uma entrada na outbox.
- **Ambiente Windows.** Antes de editar auth, `bun run format:check` já
  apontava 21 fontes CRLF. Após as mudanças, os 16 arquivos intocados de
  auth continuaram com CRLF no checkout e LF no índice. Neles,
  `bun run lint` apontou 658 ocorrências de remoção de CR e
  `bun run format:check` falhou. Ambos passaram na cópia temporária das
  mesmas fontes com os finais de linha do índice. Nenhuma reformatação de
  código alheio foi aplicada na worktree.

### Integração e continuidade

Conciliar aditivamente as dependências, variáveis e providers do Passo 5 em
`repos/partner/package.json`, `.env.example`, `src/infrastructure/infrastructure.module.ts`,
`bun.lock`, schema/migrations e neste registro. Preservar a escrita condicional
por `expectedSellerId` se existir na base integrada, junto de `saveWorker`.
Regenerar contratos a partir dos protos combinados e repetir o teste de
concorrência com o handler do Passo 4 quando disponível. A parte de roster
está pronta para o Passo 7. O aceite global desse passo requer confirmar os
Passos 4 e 5 na base integrada. Nenhuma API pública, P-05 ou consulta dos
Passos 7 e 8 foi adicionada.

## Registro de 2026-12-25 — implementação do produtor de P-02

### Entrega e regras

- **R-006, R-007.** Em `repos/payment`, `src/domain/model/seller-profile.ts` valida o cadastro fiscal de PF e PJ. `src/infrastructure/iopay/iopay-seller-registration.gateway.ts` e `iopay-seller.mapper.ts` verificam os campos específicos do provedor e mapeiam consulta e criação. `iopay-client.ts` compartilha a autenticação com `iopay-card-tokenization.gateway.ts`, com tokens separados por finalidade. A configuração fica em `.env.example`.
- **R-008, R-022, R-091.** `src/application/seller/commands/register-seller.handler.ts` devolve somente o identificador interno confirmado. `seller.module.ts`, `application.module.ts` e `infrastructure.module.ts` registram o comando e as portas `seller.repository.ts` e `seller-registration.gateway.ts`. A divisão entre transações locais e HTTP está descrita em `repos/order/docs/04-application-layer.md`.
- **Idempotência de P-02.** `prisma/schema.prisma`, a migration `20261225153000_register_seller` e `src/infrastructure/repositories/seller-prisma.repository.ts` persistem reserva, identidade externa e confirmação por conteúdo. Um envio incerto bloqueia nova criação para o documento. A repetição tenta localizar o cadastro. Ausência persistente nesse estado requer revisão operacional.
- **R-005, R-111.** O esquema e o receptor de `partner` permanecem inalterados. A coordenação do vínculo cabe ao backoffice. A seleção na Operation pertence ao Passo 4.

### Evidências locais

- `bun run test` passou com 210 testes no monorepo, incluindo 50 em `payment` e 103 em `partner`. A instância PostgreSQL 18.3 isolada recebeu migrations em bases exclusivas. As variáveis usadas foram `PAYMENT_SELLER_TEST_ADMIN_DATABASE_URL`, `PARTNER_SELLER_TEST_ADMIN_DATABASE_URL` e `PARTNER_TEST_ADMIN_DATABASE_URL`.
- Em `repos/payment/test`, `seller-registration.integration.spec.ts` cobre sete cenários com PostgreSQL, CLS e CommandBus reais e porta externa simulada. Inclui concorrência, conflito de chave, troca de representante, rejeição, indisponibilidade, duplicidade e recuperação de resposta perdida. `iopay-seller-registration.spec.ts` e `seller-fixtures.ts` cobrem perfil e chamadas HTTP simuladas. Os seis testes de `repos/partner/test/partner-seller.integration.spec.ts` passaram separadamente.
- Verificação adicional em Node.js com o `SellerModule` compilado, adapter IO Pay real, HTTP simulado e PostgreSQL isolado. Duas execuções do mesmo comando retornaram o mesmo `sellerId` e produziram uma única requisição de criação.
- `bun run typecheck` passou na raiz. Em `payment`, passaram `lint`, `format:check`, `prisma:validate` e `build`. O lint da raiz parou em `auth` com 876 ocorrências de CRLF no checkout Windows. ESLint sobre os 21 arquivos TypeScript de `auth` em LF no índice do Git passou sem ocorrências. Os lints de `partner` e `webclient` também passaram individualmente.

### Pendências

Validar no sandbox as permissões da plataforma, `created_by`, CPF do representante PJ e a unidade da receita estimada conforme o [plano de integração](../payment/plano-integracao-iopay.md). Não houve solicitação real à Sellers API, chamada ponta a ponta pelo backoffice nem cobrança. P-03, ativação e transporte público continuam fora deste incremento.

## Registro de 2026-12-25 — Passo 4, seleção inicial do Seller

### Entrega e regras

- **R-005, R-008 e R-111.** Em `repos/partner/src/application/operation`, `operation.module.ts` registra o [handler de seleção](../../repos/partner/src/application/operation/commands/select-operation-seller.handler.ts) e o `DomainEventPublisher` do kernel. O comando recebe `operationId` e `sellerId`. A consulta do vínculo usa o Partner carregado da própria Operation. Operation ausente, Seller sem vínculo e tentativa de troca resultam em erros distintos.
- **R-022 e R-091.** A porta `operation.repository.ts`, o adapter `operation-prisma.repository.ts` e `operation.mapper.ts` gravam somente a referência do Seller. A atualização exige que a Operation ainda pertença ao mesmo Partner e permaneça sem Seller. Se outra transação vencer, o handler relê a seleção e só retorna sucesso quando o Seller coincide. Apenas a transação vencedora grava o evento e sua mensagem na outbox. O schema existente foi suficiente.
- **R-113, R-050 e R-093.** Nenhuma ativação de Bar, cópia de Seller, alteração de catálogo ou estoque. O comando é interno e não depende de credencial financeira.

### Evidências locais

- [Sete testes de aplicação](../../repos/partner/src/application/operation/commands/select-operation-seller.handler.spec.ts) e [seis de integração](../../repos/partner/test/select-operation-seller.integration.spec.ts) cobrem validação, vínculo, concorrência, idempotência, falhas e isolamento. O teste de rollback injeta uma falha após gravar a mensagem e comprova a reversão de Operation, evento e outbox. O teste de sucesso confere `operation.seller-selected` v1, `partner-service`, payload, correlação e reuso do `eventId`.
- `test/partner-test-database.ts` prepara os bancos isolados de P-02 e do Passo 4. `test/run-partner-integration.ts` inclui o Passo 4. Com `PARTNER_TEST_ADMIN_DATABASE_URL`, `bun run --cwd repos/partner test:integration` passou nos 20 cenários de fundação, criação e seleção. Usamos PostgreSQL 18.3, CLS, CommandBus e adapters de persistência reais. O worker e a conexão RabbitMQ ficaram desativados para inspecionar a outbox pendente.
- Com as três variáveis de teste de banco descritas no registro anterior, `bun run test` passou em 223 testes, dos quais 116 em `partner`. `bun run typecheck` passou na raiz. Em `partner`, passaram `lint`, `format:check`, `prisma:validate` e `build`.

### Pendências

P-03 deve confirmar a aptidão em `payment` antes do Passo 5. Permanecem pendentes a homologação da Sellers API, a coordenação externa do onboarding, o transporte público do Passo 8 e a verificação ponta a ponta com o broker.

## Registro de 2026-12-25 — P-03, resolução do Seller em payment

### Entrega e regras

- **R-059 e R-113.** O servidor [ResolveSeller](../../repos/contracts/proto/payment/v1/payment.proto) consulta o cadastro confirmado em `payment`. O [handler](../../repos/payment/src/application/seller/queries/resolve-seller.handler.ts) usa `SellerRepository.findForResolution` e `SellerEligibilityGateway`. A [regra do piloto](../../repos/payment/src/domain/model/seller-eligibility.ts) exige cadastro ativo, pagamentos online e crédito ou Pix habilitado. O Passo 5 deve chamar a consulta antes de ativar o Bar.
- **R-091.** `seller.grpc-controller.ts`, `entrypoint.module.ts`, `seller.module.ts`, `infrastructure.module.ts` e `grpc-exception.filter.ts` ligam o RPC ao QueryBus e preservam os códigos do ADR-009. Apenas o UUID interno cruza a fronteira. O adapter [IO Pay](../../repos/payment/src/infrastructure/iopay/iopay-seller-eligibility.gateway.ts) confere a identidade externa e a origem. Cadastro e resolução compartilham o escopo verificado em `iopay-client.ts`.
- `PAYMENT_SELLER_RESOLUTION_TIMEOUT_MS` limita a operação completa a 5 s por padrão. Um prazo menor do chamador prevalece. A consulta não atualiza o cadastro, não emite eventos e não altera Bars.

### Evidências

- [Contrato protobuf](../../repos/contracts/src/payment-seller.spec.ts), [oito cenários de aplicação e HTTP](../../repos/payment/test/seller-resolution.spec.ts) e [quatro testes de integração](../../repos/payment/test/seller-resolution.integration.spec.ts) passaram. A integração usou gRPC local, Nest, CLS e PostgreSQL reais, com HTTP simulado e banco exclusivo preparado por `seller-test-database.ts`. Foram verificados sucesso, revalidação, ID inválido, ausência, inaptidão, indisponibilidade e cancelamento do HTTP por prazo excedido.
- `bun run test` passou nos 236 testes do monorepo, incluindo 62 em `payment`. Passaram o typecheck da raiz, build e lint de `contracts` e `payment`, formatação e validação Prisma de `payment`. A segunda geração produziu os mesmos arquivos de contrato, verificados por hash. Os artefatos gerados de auth e order permaneceram idênticos aos encontrados no início deste incremento.
- No sandbox, o adapter compilado consultou um PF e um PJ por ID com HTTP 200 e classificou ambos como inaptos. Os dois estavam pendentes e tinham crédito e Pix habilitados. Entre os 17 Sellers vinculados da listagem, nenhum estava ativo. O sucesso de P-03 foi validado com HTTP simulado. Nenhum cadastro, vínculo ou pagamento foi criado no sandbox.

### Pendências

Validar a resposta positiva no sandbox quando houver um Seller ativo da plataforma. O cliente em `partner` e o comando `ActivateBarForCharging` pertencem ao Passo 5. A homologação de criação e reconhecimento por documento em P-02 continua independente dessa integração.

## Registro de 2026-12-25 — Passo 5, ativação do Bar para cobrança

### Base e escopo

O worktree `feat/bar-activation` partiu de `48342ad` sem as mudanças locais de P-02 produtor, Passo 4 e P-03. Os pré-requisitos vieram do worktree `feat/connect-iopay` no mesmo commit, sem alterar a origem nem copiar credenciais. O protobuf foi regenerado pelo script da raiz. O Passo 5 reutiliza esse contrato, o schema existente de partner, o aggregate `Bar` e o evento v1. Não há nova migration de partner ou exposição no BFF.

### Implementação e rastreabilidade

- **R-059, R-091, R-113.** `src/infrastructure/clients/payment-seller-resolution.grpc-client.ts` implementa `SellerResolutionGateway` com o método e os codecs de `@tap/contracts/payment/v1`. A configuração de `PAYMENT_GRPC_URL` e `PAYMENT_SELLER_RESOLUTION_TIMEOUT_MS` está em `repos/partner/.env.example`. O prazo padrão é 5 s. Uma tentativa por comando distingue ID inválido, Seller ausente, inaptidão, indisponibilidade e prazo excedido. Confirmação vazia ou divergente é erro técnico. `infrastructure.module.ts`, `bar.module.ts`, `package.json` e `bun.lock` ligam os providers e dependências.
- **R-111, R-116.** `src/application/bar/commands/activate-bar-for-charging.handler.ts` resolve a Operation exclusivamente por `ownerOperationId`, exige seleção e consulta o par confirmado. `@Transactional(Propagation.Never)` impede executar o RPC dentro de uma transação. Depois da confirmação, `lockForActivation` em `bar.repository.ts` e `bar-prisma.repository.ts` relê o Bar com `FOR UPDATE` e a Operation e o vínculo com `FOR SHARE`, conferindo os mesmos IDs. Alteração do contexto durante o RPC resulta em conflito. `bar.mapper.ts` reidrata apenas o estado do Bar.
- **R-023, R-070.** O único input é `barId`. A transição independe de expediente e Ticket. O método de escrita `@Transactional()` persiste o Bar e usa `DomainEventPublisher` com `partner-service` na mesma transação CLS. A resposta contém `barId`, `ownerOperationId` e `chargeActivationStatus`. Somente a chamada que grava o fato devolve o `correlationId`. Um Bar já ativo dispensa nova resolução. Concorrentes que encontram o Bar ativo após o bloqueio também retornam sem escrita.
- A fronteira transacional e o adapter estão documentados nos capítulos 02, 04 e 05 de `repos/order/docs/`. O [catálogo de eventos](../servicos-e-eventos.md) inclui seleção e ativação. A aptidão consultada não garante autorização financeira futura.

### Evidências locais

- **34 testes novos** em partner. Nove em `activate-bar-for-charging.handler.spec.ts`, nove em `test/payment-seller-resolution.grpc-client.spec.ts` e 16 em `test/activate-bar-for-charging.integration.spec.ts`. A [fixture gRPC](../../repos/partner/test/seller-resolution-server.ts) usa um servidor local com respostas controladas. A suíte verifica prazo padrão e timeout real, ID divergente, mudança de dono, Partner, Seller ou vínculo durante o RPC, quatro chamadas simultâneas e rollback após gravação real no stream ou na outbox. Somente uma chamada concorrente gravou o evento.
- `test/partner-test-app.ts` compartilha a configuração Nest, CLS e Prisma com o Passo 4. `partner-test-database.ts` cria bases exclusivas e `run-partner-integration.ts` inclui a ativação. `bun run --cwd repos/partner test:integration` passou nos **36 cenários**, com 166 asserções. Os seis cenários adicionais da relação Partner–Seller rodaram na regressão.
- `bun run test` passou com **270 testes, 0 falhas e 0 pulados**, incluindo 150 de partner e 62 de payment. Bun 1.3.12, Prisma 7.9.1 e PostgreSQL 18.3 isolado, com `PARTNER_TEST_ADMIN_DATABASE_URL`, `PARTNER_SELLER_TEST_ADMIN_DATABASE_URL` e `PAYMENT_SELLER_TEST_ADMIN_DATABASE_URL`. As migrations foram aplicadas em bancos novos, sem reset. A base da ativação nessa execução foi `tap_step5_b0591bc4050945b4801aea4e3df370b5`.
- Verificação adicional em Node.js com os dois serviços compilados, gRPC, PostgreSQL, CLS e worker reais. Apenas HTTP financeiro e destino RabbitMQ simulados. Uma fixture pendente impediu a ativação. A resposta ativa permitiu a transição. A repetição dispensou nova consulta. O único envelope de ativação entregue pelo worker conservou o `eventId` do stream e o `correlationId` retornado. O teste não comprova entrega por um broker real.
- Passaram `prisma:generate`, `prisma:validate`, `typecheck` e `build` da raiz. Lint e formatação de partner passaram no workspace. Para verificar os contratos sem incorporar mudanças ao índice do usuário e evitar diferenças de CRLF de auth, uma cópia isolada com LF e o mesmo lockfile passou em `bun install --frozen-lockfile`, `contracts:verify`, `lint` e `format:check`.

### Homologação

A IO Pay recusou a criação no sandbox e nenhum dos 17 Sellers listados estava ativo na verificação anterior. Aguardar o suporte e um recebedor ativo da plataforma. Nesta etapa não houve tráfego para a IO Pay, mudança de credenciais, criação de Seller externo ou movimentação financeira. A validação positiva no sandbox e o fluxo de onboarding pelo backoffice continuam pendentes.
## 2026-12-25 — Integração do Passo 5 com a equipe operacional em develop

A base `fcc2c27` já continha P-04 e o Passo 6. O merge de `feat/bar-activation` (`25d0641`) preservou os clientes de auth e payment, a escrita condicional do Seller e a persistência de Workers. O teste em `worker-roster.integration.spec.ts` agora executa `SelectOperationSellerCommand` pelo CommandBus em paralelo com mudanças no roster. Os dois eventos da Operation mantiveram versões consecutivas e uma mensagem de outbox por evento. Os doubles de RabbitMQ atendem ao encerramento do kernel por `stopConsuming`.

Na regressão de R-006, uma segunda reserva podia ficar visível depois da confirmação concorrente. A repetição agora recupera `confirmedAt` apenas para o mesmo Seller, escopo do provedor e hash da solicitação. O teste de `seller-registration.integration.spec.ts` reproduziu o erro antes da correção e passou sem nova consulta externa. Outro representante continua exigindo validação própria.

### Verificação local da integração

- Passaram instalação com lockfile congelado, geração e validação Prisma, `contracts:verify`, lint, typecheck, formatação e build. Contratos regenerados com o protoc 37.0 fixado em develop. O build do webclient avisou sobre o tamanho de chunks. Nenhum arquivo de frontend foi alterado.
- Regressão com PostgreSQL 18.3 isolado, CLS e gRPC locais. `bun run test` registrou **974 aprovações e zero falhas**, incluindo 167 em partner e 108 em payment. Usamos `OUTBOX_IT_DATABASE_URL`, `PARTNER_TEST_ADMIN_DATABASE_URL`, `PARTNER_SELLER_TEST_ADMIN_DATABASE_URL`, `PAYMENT_SELLER_TEST_ADMIN_DATABASE_URL` e `ROSTER_TEST_ADMIN_DATABASE_URL`.
- Em auth, o carregamento prévio dos handlers pela integração de P-04 interfere no mock do decorator transacional de dois testes unitários. Executamos P-04 em outro processo com `AUTH_TEST_ADMIN_DATABASE_URL` e `bun test test/auth-subject.integration.spec.ts` em `repos/auth`. Os **três testes passaram**. As cinco entradas puladas no relatório da raiz incluem esses três testes e os dois hooks. Total de **977 testes aprovados** nas duas execuções. O teste do SMTP simulado oscilou em execuções anteriores e passou na regressão final.
- Sem acesso à IO Pay. A homologação positiva do Passo 5 depende do Seller ativo no sandbox. A próxima entrega de código é o Passo 7.
