# Plano de integração da Tap com a IO Pay

Cadastro, seleção, resolução e ativação de Bar implementados · Homologação com Seller ativo pendente

**O serviço `partner` consulta a aptidão do recebedor em `payment` antes de ativar um Bar.** A ativação é interna e não movimenta dinheiro. A autenticação e a leitura de Sellers pendentes passaram no sandbox em P-03. Faltam a validação com um recebedor ativo da plataforma, a homologação de criação e reconhecimento por documento e a chamada coordenada pelo backoffice.

**Primeira venda proposta — cartão salvo, em uma parcela, na leitura de uma Ficha de Bar.** Essa escolha aproveita a carteira existente e preserva o momento da cobrança definido pela Tap. Validar Pix em sandbox em paralelo e liberá-lo primeiro na compra de ingresso, quando houver reserva de lote e tratamento de expiração. A prioridade comercial e a distribuição de taxas ainda precisam de decisão.

O piloto terá um único recebedor por venda. Boleto, saldo interno, antecipação, repasses automáticos e parcelamento ampliado ficam fora da proposta inicial. Se a remuneração da Tap depender de split desde a primeira venda, sua homologação passa a ser pré-requisito do piloto.

| Sequência | Responsável principal | Resultado verificável |
|---|---|---|
| 0. Contrato e sandbox | Produto, financeiro e engenharia | Saber quem cobra, quem recebe e como conferir uma transação incerta. |
| 1. Seller | `payment`, backoffice e `partner` | Cadastrar uma vez, vincular, selecionar e verificar aptidão em entregas separadas. |
| 2. Carteira e pedido | `payment`, `order`, `inventory` e `webclient` | Validar comprador, cartão, operador, preço, estoque e recebedor. |
| 3. Cobrança e webhook | `payment` e `order` | Recuperar uma resposta perdida sem cobrar de novo. |
| 4. Homologação | Engenharia e financeiro | Comprovar aprovação, recusa e compensação por meio de pagamento. |
| 5. Piloto | Operações e engenharia | Conciliar uma venda de ponta a ponta e testar a interrupção de novas cobranças. |

## O que já existe

| Área | Evidência no repositório | Consequência para a integração |
|---|---|---|
| Recebedor | O [comando em payment](../../repos/payment/src/application/seller/commands/register-seller.handler.ts) confirma o cadastro. O [receptor em partner](../../repos/partner/src/application/partner/commands/provision-partner-seller.handler.ts) grava o vínculo e a [seleção na Operation](../../repos/partner/src/application/operation/commands/select-operation-seller.handler.ts) exige esse vínculo. | O backoffice coordena o cadastro e o vínculo. A [resolução de aptidão](../../repos/payment/src/application/seller/queries/resolve-seller.handler.ts) é interna e antecede a ativação no Passo 5. |
| Carteira | O [adapter IO Pay](../../repos/payment/src/infrastructure/iopay/iopay-card-tokenization.gateway.ts) obtém tokens, cria comprador e associa cartão. O [schema](../../repos/payment/prisma/schema.prisma) guarda um comprador externo por carteira e o adapter usa um conjunto de credenciais. | Definir de quem é a carteira antes de usá-la em vários Sellers. |
| Cobrança | O [handler](../../repos/payment/src/application/payment/commands/approve-payment.handler.ts) decide com `Math.random()`. O [consumer](../../repos/payment/src/application/order/order-payment-requested.consumer.ts) descarta comprador e itens. Há somente `APPROVED` e `FAILED`, com aprovação por padrão no banco. | Persistir a intenção antes do envio e remover qualquer aprovação implícita. |
| Pedido e estoque | O [resolver de pedidos](../../repos/api-gateway/src/infrastructure/entrypoint/order.resolver.ts) recebe a identidade pelo input. A [fábrica](../../repos/order/src/application/order/factories/create-order.factory.ts) usa o preço enviado. A [reserva](../../repos/inventory/src/application/inventory/commands/reserve-inventory.handler.ts) é simulada. | Bloquear dinheiro real até validar identidade, autorização, preço e estoque no servidor. |
| Checkout | A [confirmação](../../repos/webclient/src/features/payment/ui/ConfirmPaymentMethodModal.tsx) ainda chama a API legada. A [tela da Ficha](../../repos/webclient/src/pages/checkout/ui/CheckoutPage.tsx) escuta Socket.IO. | Migrar a jornada completa por Bar. Impedir que o laboratório e o legado disparem cobranças reais pela nova integração. |

## 0. Confirmar o contrato da Tap com a IO Pay

Responsáveis propostos — produto, operações financeiras e engenharia de `payment`. Registrar as respostas e exemplos sanitizados por ambiente. A [referência principal](https://docs-api.iopay.com.br/) cobre pagamentos. A [central de desenvolvedores](https://iopay.com.br/developers) publica os contratos adicionais para plataformas.

| Decisão a fechar | Proposta e evidência necessária |
|---|---|
| Quem cria a transação e quem recebe? | Homologar cobrança pelo Seller da Operation. Confirmar quais credenciais a Tap pode usar em nome dele, escopos, limites, antifraude, Sellers API e split. Nunca substituir um Seller indisponível pela conta da Tap. |
| Quem controla os cartões? | Testar uma carteira da Tap com dois Sellers de teste. A [autorização de carteira compartilhada](https://documenter.getpostman.com/view/15909997/UVJigZXX#90b2bc38-812a-4e6c-944e-32b7374557be) dá acesso amplo a compradores e cartões. Avaliar escopo e privacidade antes de autorizar. Se inadequado, isolar comprador e cartão por Seller e solicitar nova associação onde necessário. |
| Como recuperar um envio sem resposta? | Obter da IO Pay garantia escrita sobre idempotência de criação, prazo e consistência da [busca por referência](https://docs-api.iopay.com.br/#ea14860c-e7f8-42b4-b81c-ce1fa382d12a). Até lá, usar `reference_id` somente para correlação e consulta. |
| Como validar notificações? | Solicitar o contrato de `sign_confirm`, exemplos válidos e inválidos, rotação e identificação do Seller. O [guia de notificações](https://docs.iopay.com.br/atualizacao-de-status/configurando-webhook-e-notificacoes-de-transacoes-iopay) mostra um corpo menor que a [referência atual de webhooks](https://iopay.com.br/developers/webhooks). |
| Como desfazer a venda? | Confirmar devolução Pix, reversão de pré-autorização, prazos de estorno, disputa, custos e responsabilidade por chargeback. Definir o responsável operacional e o prazo de atendimento por meio antes de liberá-lo. |

Usar credenciais distintas para [sandbox e produção](https://docs.iopay.com.br/credenciais-de-acesso), com bases HTTPS `sandbox.api.iopay.com.br/api/` e `api.iopay.com.br/api/`. Guardar segredos em cofre. Restringir destinos HTTP por ambiente e separar cache de tokens por conta, ambiente e finalidade. Renovar pelo `expires_in` do [login](https://docs-api.iopay.com.br/#9454feb4-9ee6-44eb-b977-67d1660547f8). O JWT da API principal fica em `payment`.

Em homologação, definir `IOPAY_STUB=false` e conferir `IOPAY_API_BASE_URL` no [ambiente de payment](../../repos/payment/.env.example). O [simulador](../../repos/payment/src/infrastructure/iopay/iopay-stub.ts) é habilitado por padrão em desenvolvimento. Exigir evidência de uma transação visível no painel sandbox. Não copiar URLs de produção dos exemplos.

**Saída** — matriz de permissões validada, contrato de autenticação e exemplos sanitizados. O desenvolvimento local de P-02 e dos testes de falha pode avançar enquanto as respostas externas estão pendentes.

## 1. Cadastrar o Seller e habilitar o recebimento

Seguir o [ADR-009, itens 25–34](../adr/ADR-009-partner-operation-bar.md), as [regras fiscais R-006 e R-007](../partner/requirements-manifest.json) e a ordem do [plano de implementação](../partner/operation-bar-implementation-plan.md).

### Primeira entrega de código — P-02 produtor, em payment

O comando interno `RegisterSellerCommand(idempotencyKey, input)` retorna somente `{ sellerId }` após confirmação. O [perfil fiscal](../../repos/payment/src/domain/model/seller-profile.ts) recebe `type`, `owner` e `revenueInCents`. PF exige nome e sobrenome, CPF, nascimento, contato e endereço. PJ exige ainda `business` com razão social, CNPJ, data de abertura, contato e endereço próprios. O [adapter](../../repos/payment/src/infrastructure/iopay/iopay-seller-registration.gateway.ts) valida `mcc` e `statementDescriptor` e aplica o limite de 100 caracteres da razão social no envio. Os [exemplos de teste](../../repos/payment/test/seller-fixtures.ts) mostram os dois formatos.

1. Usar uma chave opaca e estável de 8 a 128 caracteres alfanuméricos, `-` ou `_`. A [reserva em PostgreSQL](../../repos/payment/src/infrastructure/repositories/seller-prisma.repository.ts) associa a chave ao conteúdo normalizado. Reusar a chave com dados diferentes gera conflito. Há um cadastro por CPF ou CNPJ, restrito ao ambiente, conta e criador de origem. Uma nova chave com perfil já confirmado recupera a identidade existente. Dados diferentes exigem nova consulta.
2. O adapter [busca pelo documento](https://documenter.getpostman.com/view/15909997/UVJigZXX#d24143ff-4f77-45ae-ae07-a4939bb1403a) e confere criador, tipo, documento e, para PJ, CPF do representante. Só a ausência explícita (`402 seller_not_found`) permite disputar a reserva de criação. Apenas o vencedor chama `POST /v1/sellers/create/individuals` ou `/businesses`. As chamadas HTTP ocorrem fora da transação Prisma.
3. Duplicidade exige nova consulta. Negação e indisponibilidade não devolvem identidade. Após falha de autenticação, repetir o comando para consultar de novo. Se a resposta de criação se perder, a reserva impede outro envio, inclusive com outra chave. Repetir o comando apenas reconcilia por documento. Se a ausência persistir, encaminhar para revisão com a IO Pay antes de liberar nova tentativa. Não existe desbloqueio automático por tempo.
4. O backoffice externo deve guardar a confirmação sob `confirmationId` e depois chamar `ProvisionPartnerSeller(partnerId, sellerId, confirmationId)`. Se o vínculo falhar, repetir só essa etapa. O transporte público fica para o Passo 8. Cadastro confirmado não demonstra aptidão para cobrar.

**Validação local.** Aplicar a [migration de Seller](../../repos/payment/prisma/migrations/20261225153000_register_seller/migration.sql) pelo fluxo de migrations do projeto. Para executar os [testes de persistência e concorrência](../../repos/payment/test/seller-registration.integration.spec.ts), fornecer `PAYMENT_SELLER_TEST_ADMIN_DATABASE_URL` de um PostgreSQL isolado com permissão de criar banco e rodar `bun run --cwd repos/payment test`. A suíte cria e mantém uma base exclusiva. Sem essa variável os testes de banco são pulados. Os [testes HTTP](../../repos/payment/test/iopay-seller-registration.spec.ts) simulam a IO Pay.

### Homologação da Sellers API em sandbox

1. **Autenticar a conta da Tap.** Configurar `IOPAY_API_BASE_URL=https://sandbox.api.iopay.com.br/api/` e `IOPAY_STUB=false` em `payment`. O [login](https://docs-api.iopay.com.br/#9454feb4-9ee6-44eb-b977-67d1660547f8) recebe três credenciais de sandbox, `IOPAY_AUTH_EMAIL`, `IOPAY_AUTH_SECRET` e `IOPAY_AUTH_IO_SELLER_ID`. O cliente obtém o token Bearer e o renova conforme `expires_in`. O campo `PRIVATE_BEARER_TOKEN` da coleção representa esse token temporário.
2. **Validar a origem dos cadastros.** Confirmar com a IO Pay a [habilitação da plataforma](https://documenter.getpostman.com/view/15909997/UVJigZXX#195a8701-bc5f-4d54-88e1-241b8fd04ecb) e o identificador esperado em `created_by`. A Tap usa `IOPAY_SELLER_CREATOR_ID` localmente para conferir esse campo da resposta. Ele fica fora do login e do corpo de criação. Os exemplos de criação usam 32 caracteres e o de [busca por documento](https://documenter.getpostman.com/view/15909997/UVJigZXX#d24143ff-4f77-45ae-ae07-a4939bb1403a) usa um UUID com hífens. São cadastros distintos. Comparar as duas respostas para o mesmo Seller de teste antes de assumir equivalência com o ID da conta. O adapter exige correspondência exata e bloqueia o cadastro enquanto faltar essa configuração.
3. **Validar cadastro e reconhecimento.** Os exemplos de [pessoa física](https://documenter.getpostman.com/view/15909997/UVJigZXX#8a72dfe2-4c1e-4e5e-8ab2-3525a44125f1) e [pessoa jurídica](https://documenter.getpostman.com/view/15909997/UVJigZXX#9eac3d8c-5865-46fe-a81a-168296e5d95d) retornam HTTP 201 com `status=pending` e `online_payments="1"`. Ambos demonstram que o cadastro pode continuar pendente. Conferir o `io_seller_id` do novo recebedor, o CPF do representante PJ em `owner_taxpayer_id` e a unidade de `revenue` (assumida em reais). A Tap envia `send_welcome_email=false` para evitar convites automáticos.
4. **Testar falhas.** Cobrir documento duplicado (`400 duplicate_taxpayer_id`), falta de permissão (`403 not_allowed_to_use_this_resource`) e perda da resposta após criação. Verificar um único vínculo no fluxo coordenado. O simulador de carteira não confirma Sellers.

### Resultados do sandbox da Tap

- Login principal e autenticação para tokenização retornaram HTTP 200 com tokens distintos. A consulta de MCCs excedeu o limite de cinco segundos na primeira tentativa e passou na repetição com o limite padrão. Nenhum timeout do serviço foi alterado.
- A [consulta por ID](https://documenter.getpostman.com/view/15909997/UVJigZXX#9ea725fd-7b80-4d92-90f2-26c70c3f8315) da plataforma retornou `status=active` e `allow_register_seller=1`. A [listagem](https://documenter.getpostman.com/view/15909997/UVJigZXX#fb5e8dee-8324-43e1-a176-967b205c3424) mostrou correspondência exata entre `created_by` e o ID da plataforma em cinco de cinco registros examinados. A conferência por ID de um Seller PF e outro PJ confirmou a mesma origem. Isso fundamenta a configuração local de `IOPAY_SELLER_CREATOR_ID` para este sandbox. Validar produção separadamente.
- Nos dois cadastros consultados por ID, `status=pending` coexistia com `online_payments=1`, `enable_credit="S"` e `enable_pix="S"`. Em P-03, conferir o estado do recebedor e os indicadores aplicáveis de forma explícita. Os indicadores de meio de pagamento isolados não comprovam aptidão.
- As respostas de listagem e detalhe não traziam `taxpayer_id` nas amostras. Para fechar P-02, usar dados de homologação autorizados e comparar criação e busca por documento do mesmo Seller, inclusive `created_by`, `taxpayer_id`, `io_seller_id` e, em PJ, `owner_taxpayer_id`. Nenhum Seller ou pagamento foi criado nesta verificação.
- **Tentativa de criação no sandbox.** A API recusou o primeiro telefone de teste. Após a correção, tanto `POST /v1/sellers/create/individuals` quanto `POST /v1/sellers/create/businesses` retornaram HTTP 400 com `error.category=forbidden`. O login funcionou e a conta informou `allow_register_seller=1`. Esse indicador sozinho não comprova permissão de escrita. A busca por ambos os documentos retornou `402 seller_not_found` e a listagem permaneceu em 17 cadastros. Não houve confirmação local. Antes de repetir, confirmar com a IO Pay a autorização de criação para o usuário de integração no sandbox.

### Seleção implementada no Passo 4 de partner

O comando interno `SelectOperationSellerCommand(operationId, sellerId)` obtém o Partner a partir da Operation e exige um vínculo confirmado com o Seller. A primeira seleção grava `Operation.sellerId`, o evento `operation.seller-selected` e a mensagem na outbox na mesma transação. Repetições iguais devolvem o mesmo par de IDs sem nova gravação. A troca de Seller é recusada. Os [testes de integração](../../repos/partner/test/select-operation-seller.integration.spec.ts) cobrem concorrência, reversão após falha na outbox e isolamento entre Operations. A seleção não chama a IO Pay nem ativa os Bars.

### P-03 implementado em payment — resolução da aptidão

O [RPC `tap.payment.v1.PaymentService/ResolveSeller`](../../repos/contracts/proto/payment/v1/payment.proto) recebe e devolve somente `seller_id`, o UUID interno. O [handler](../../repos/payment/src/application/seller/queries/resolve-seller.handler.ts) lê a referência local e confere ambiente, conta e criador. O [adapter](../../repos/payment/src/infrastructure/iopay/iopay-seller-eligibility.gateway.ts) usa o ID externo persistido para [consultar o Seller por ID](https://documenter.getpostman.com/view/15909997/UVJigZXX#9ea725fd-7b80-4d92-90f2-26c70c3f8315). Confere `io_seller_id` e `created_by` a cada resolução. A consulta não grava estado nem reaproveita decisões anteriores.

A [regra do piloto](../../repos/payment/src/domain/model/seller-eligibility.ts) exige `status=active`, `online_payments=1` e pelo menos um meio habilitado entre crédito e Pix. O adapter interpreta `1` e `0` numéricos ou textuais para pagamentos online e `S` e `N` para os meios. A cobrança precisa revalidar o meio escolhido, limites e parcelas. A autorização para cadastrar outros Sellers e a configuração de repasse têm finalidades distintas.

| Resposta gRPC | Interpretação em partner |
|---|---|
| `OK` | O ID interno foi confirmado para cobrança online. Conferir se coincide com o ID selecionado. |
| `INVALID_ARGUMENT` | Formato inválido do identificador interno. |
| `NOT_FOUND` | Não há registro local desse Seller. |
| `FAILED_PRECONDITION` | Há registro local, mas o cadastro está sem confirmação, fora do escopo, ausente de forma explícita no provedor ou inapto. |
| `UNAVAILABLE` | Indisponibilidade do banco ou da API, falha de autenticação, configuração inválida ou resposta sem identidade e indicadores verificáveis. |
| `DEADLINE_EXCEEDED` | Prazo esgotado. A variável `PAYMENT_SELLER_RESOLUTION_TIMEOUT_MS` limita a operação inteira a 5.000 ms por padrão. Prevalece o prazo mais curto entre serviço e chamada gRPC. |

Os [testes de integração](../../repos/payment/test/seller-resolution.integration.spec.ts) usam gRPC e PostgreSQL reais com HTTP simulado. No sandbox da Tap, nenhum dos 17 Sellers vinculados da listagem consultada estava ativo. O adapter real recusou corretamente um PF e um PJ pendentes. O cenário positivo ainda precisa de um Seller ativo da plataforma. O cadastro ativo da própria Tap não serve como substituto.

### Passo 5 implementado em partner — ativação do Bar

O [comando interno](../../repos/partner/src/application/bar/commands/activate-bar-for-charging.handler.ts) recebe apenas `barId`. Ele usa a Operation indicada por `ownerOperationId`, verifica a seleção e o vínculo do Partner e chama [ResolveSeller](../../repos/partner/src/infrastructure/clients/payment-seller-resolution.grpc-client.ts) uma vez fora da transação. Em [partner](../../repos/partner/.env.example), configurar `PAYMENT_GRPC_URL` (padrão `localhost:50054`) e `PAYMENT_SELLER_RESOLUTION_TIMEOUT_MS` (padrão 5.000 ms). O servidor aplica também seu próprio limite.

O ID devolvido deve ser o solicitado. Resposta vazia ou divergente é falha de integração. Rejeições de negócio, falhas técnicas e prazos vencidos deixam o Bar intacto. Para falhas transitórias, repetir o comando. A transação local confirma novamente o dono, o Partner, a seleção e o vínculo sob bloqueio antes de gravar o estado e `bar.activated-for-charging` v1 no stream e na outbox. Um Bar já ativo retorna sucesso sem nova consulta nem evento. A aptidão deve ser verificada de novo quando houver cobrança.

Os [testes de contrato](../../repos/partner/test/payment-seller-resolution.grpc-client.spec.ts) exercitam o prazo e os códigos gRPC. Os [testes de integração](../../repos/partner/test/activate-bar-for-charging.integration.spec.ts) usam PostgreSQL, CLS e gRPC local com respostas financeiras simuladas. Para executá-los, definir `PARTNER_TEST_ADMIN_DATABASE_URL` em uma instância isolada com permissão para criar bancos e rodar `bun run --cwd repos/partner test:integration`.

**Homologação pendente.** Os 17 Sellers listados no sandbox estavam sem status ativo e a criação retornou `forbidden`. Confirmar as permissões com o suporte da IO Pay. Quando houver um Seller ativo da plataforma com cadastro reconhecido e vínculo confirmado, selecionar seu ID interno e ativar um Bar de teste. Verificar o ID retornado por P-03, o estado do Bar e um único evento com o mesmo `eventId` no stream e na outbox após uma repetição. Não é preciso cobrar para homologar o Passo 5.

### Repasse

- **Operação financeira.** Acompanhar separadamente [documentos e prova de vida](https://documenter.getpostman.com/view/42214416/2sBYHQ1hZb), [aceite contratual](https://documenter.getpostman.com/view/42214416/2sBYHaPxAj) e conta bancária de mesma titularidade para repasses. Confirmar a variante das rotas bancárias com a IO Pay. O [portal](https://iopay.com.br/developers/sellers) e a [coleção](https://documenter.getpostman.com/view/15909997/UVJigZXX#a71bb20d-2fbf-42e0-828d-a49b97337364) diferem no parâmetro `ID_DEV`.

**Aceite** — cadastro pendente pode ser reconhecido. Bar com Seller inapto permanece inativo. Falha transitória permite nova consulta. Comprovar o destino do repasse antes do piloto.

## 2. Preparar carteira e pedido

Estas duas frentes podem avançar em paralelo. A primeira cobrança exige ambas.

### Comprador e cartão — payment e webclient

- Reutilizar o [fluxo síncrono da carteira](../adr/ADR-008-payment-wallet-sync.md). Extrair a [criação de comprador](https://docs-api.iopay.com.br/#77ed5438-c243-4f01-8179-9ee18fb25862) do cadastro exclusivo de cartão para permitir Pix sem cartão. Tratar conflito de documento sem vincular contas por mera coincidência de CPF. Persistir o comprador no escopo autorizado mesmo que a associação posterior falhe.
- Usar a [sessão especial](https://docs-api.iopay.com.br/#ac6701c0-1948-4295-b26c-1e5ccde94f61) de curta duração apenas para [tokenização direta no navegador](https://docs-api.iopay.com.br/#6976775e-c59c-4a42-bcdb-dd5c2f1740f2). PAN e CVV nunca chegam à Tap. Confirmar o bearer exigido para [associação](https://docs-api.iopay.com.br/#c2a732d8-791d-4e10-b704-a990a1094e3a), pois o adapter usa hoje o especial. Usar o `id_card` retornado como referência externa. O cliente seleciona o ID interno do cartão.
- Descontinuar a persistência e a devolução de `cardToken` após associação. Migrar primeiro os leitores [GraphQL](../../repos/webclient/src/features/payment/api/wallet.graphql.ts) e [gRPC](../../repos/contracts/proto/payment/v1/payment.proto), depois limpar os dados antigos. Reconciliar associações incertas pela listagem de cartões. Remover logs de resposta integral e o [fallback automático para cartão simulado](../../repos/webclient/src/features/payment/api/wallet.client.ts) durante homologação.
- Bloquear o uso da [verificação local de valor](../../repos/payment/src/application/wallet/card-auth.policy.ts) como prova de titularidade. Em produção a função retorna `null` e o [handler](../../repos/payment/src/application/wallet/commands/authenticate-card.handler.ts) pula a comparação. Decidir com produto e IO Pay se haverá verificação real ou retirada dessa etapa. Rever cartões antigos marcados pelo simulador.

**Aceite** — comprador sem cartão pode pagar via Pix. Cartão alheio, bloqueado ou sem autorização para aquele Seller é rejeitado. Revogar a autorização interrompe o uso compartilhado. Nenhum simulador mascara uma falha de sandbox.

### Ficha e Order — order, partner, inventory e api-gateway

Respeitar [R-053 a R-059, R-111 e R-116](../partner/operation-bar.packet.md). Na emissão da Ficha, guardar a referência da escolha do comprador e o valor aceito. **Gerar ou exibir a Ficha não cria uma cobrança.** Na leitura, validar o operador e o Bar, recuperar o comprador da Ficha e criar um único Order por Ficha, mesmo com duas leituras concorrentes. Revalidar o preço no catálogo e exigir novo aceite se o valor mudou.

- Resolver Bar → Operation dona → Seller no servidor. Em evento com Bar anexado, o ingresso pertence ao Seller do evento e o consumo ao da Operation dona do Bar. Substituir o uso isolado de `shopId` por identificação confiável do contexto. Proteger a criação, leitura, consultas e timeline por sessão e titularidade. O [BFF](../adr/ADR-006-api-gateway-bff-puro.md) só autentica e delega.
- Manter a [saga de order](../adr/ADR-002-saga-orquestrada.md) com reserva antes do pagamento. Versionar [`order.payment-requested`](../../repos/order/src/domain/events/order-payment-requested.event.ts) separadamente dos comandos de estoque. Preservar comprador, pedido, itens, total em centavos e parcelas. Incluir `sellerId`, método e referência opaca da escolha validada em `payment`. Congelar a escolha mesmo se o cartão padrão mudar. Incluir os novos campos no controle de idempotência do pedido.
- Implantar o consumidor compatível antes do produtor. Impedir chamadas reais para mensagens antigas sem contexto, simuladores e páginas de monitoramento. Manter CPF, dados de cartão, credenciais, dados antifraude e código Pix fora de eventos, timeline e logs.

**Aceite** — emissão gera zero débitos. Duas leituras geram um pedido. Preço manipulado, operador de outro Bar, Seller trocado ou entrada sem contexto impedem cobrança. Validar com estoque real e testar a troca do cartão padrão entre reserva e pagamento.

## 3. Substituir a aprovação aleatória por cobrança recuperável

Implementar primeiro com simulador determinístico e falhas injetáveis, aproveitando a [US-20](../backlog/US-20-idempotencia-e-resultado-incerto-no-pagamento.md). A integração externa é uma entrega adicional. Manter um `Payment` por `orderId` e uma tentativa de cobrança no piloto. Uma tentativa ambígua bloqueia nova cobrança do mesmo pedido.

Ampliar o schema de `payment` para guardar método, comprador, Seller, valor em `Cents`, referência, ID externo, prazos e histórico de decisões. Remover o padrão `APPROVED`. Preservar os registros históricos, identificando os simulados para excluí-los da conciliação. Registrar a entrada de webhooks e as tarefas pendentes em tabelas próprias. A outbox do kernel continua dedicada aos eventos de domínio.

| Momento | Ação de payment | Recuperação |
|---|---|---|
| Receber o comando | Em um handler `@Transactional()`, deduplicar `eventId`, gravar o pagamento pendente e a tarefa de envio na mesma transação. Aplicar unicidade por pedido e referência. | A reentrega recupera o estado persistido. Uma referência com dados divergentes gera alerta. |
| Enviar | Um executor reserva a tarefa atomicamente, registra o início do envio e confirma a transação local. Só então chama a IO Pay por uma porta abstrata, fora da transação Prisma. Proposta de `reference_id` para o piloto — UUID do pedido. | Timeout, resposta ilegível ou queda após iniciar envio levam à reconciliação. Expirar a reserva do executor nunca autoriza repetir o POST. |
| Registrar resultado | Outra transação grava o ID da transação externa, estado e evidência mínima. Aplicar a transição uma única vez com controle de concorrência. | Resposta, webhook e consulta periódica passam pela mesma regra. Divergências vão para revisão. |
| Informar a saga | Publicar o resultado pelo `DomainEventPublisher` com estado, event store e outbox atômicos. Preservar `correlationId` e usar o evento de origem como causa. | Cada fato conserva seu próprio `eventId` na reentrega. O [dedupe do broker](../adr/ADR-005-at-least-once-dedupe-eventid.md) e a proteção do POST externo são independentes. |

### Webhook e reconciliação

1. Expor somente a rota HTTPS proposta `POST /webhooks/iopay` no ingresso de `payment`. Limitar tamanho e taxa, verificar assinatura pelo contrato homologado e validar o contexto. Persistir a notificação válida antes de responder **HTTP 200**, inclusive em repetição já gravada. Falha de gravação deve permitir reenvio. A [IO Pay prevê mais três tentativas](https://iopay.com.br/developers/webhooks).
2. Processar em segundo plano. O `id` identifica a transação e pode aparecer em vários estados. Deduplicar entregas equivalentes sem eliminar mudanças posteriores. [Consultar a transação](https://docs-api.iopay.com.br/#a32c0609-aebc-441a-be3c-55fdada77efa) com a credencial esperada e conferir referência, destinatário, comprador, meio, moeda e valor. A notificação sozinha nunca autoriza a venda.
3. Varrer pendências mesmo sem webhook. Sem ID externo, usar `GET /v1/transaction/list?reference_id=…` no escopo correto e consultar o resultado por ID. Uma correspondência válida permite retomar. Nenhuma exige espera com prazo e posterior revisão. Múltiplas exigem investigação imediata. Não repetir o débito por ausência na lista.
4. Coordenar o prazo da reserva com a [US-12](../backlog/US-12-watchdog-timeout-saga.md). Antes de liberar estoque, consultar o pagamento e impedir envio tardio de tarefa ainda não iniciada. Se persistir a incerteza, escalar com prazo e responsável. Uma aprovação após liberação abre compensação financeira. Falha de confirmação do estoque após pagamento exige retentativa idempotente e, se inviável, compensação.

**Aceite** — reproduzir queda entre POST e gravação, dois executores, webhook antecipado, repetido, inválido, ausente ou fora de ordem. Com PostgreSQL e RabbitMQ, verificar no máximo um envio de criação por tentativa e um fato terminal lógico, inclusive ao reprocessar a DLQ.

## 4. Homologar os meios de pagamento

Usar [`POST /v1/transaction/new/{ID_CUSTOMER}`](https://iopay.com.br/developers/api-base) com o comprador externo, `io_seller_id`, `reference_id`, `amount` em centavos e BRL. Normalizar valores decimais de respostas em centavos exatos e interpretar explicitamente indicadores como `"0"` e `"1"`. Validar tanto respostas encapsuladas em `success` quanto objetos diretos. HTTP 2xx sozinho não comprova pagamento.

| Observação verificada | Decisão da Tap |
|---|---|
| Cartão com `succeeded`, captura confirmada e antifraude resolvido quando aplicável | Emitir `payment.approved` e solicitar confirmação do estoque. |
| Pix com `succeeded` e `confirmed = 1` | Emitir `payment.approved` após conciliar o valor. |
| `pending`, `pre_authorized` ou análise em andamento | Manter `AWAITING_PAYMENT`. Nenhum fato terminal. |
| Recusa definitiva ou expiração confirmada sem pagamento | Emitir `payment.failed` com motivo sanitizado. `order` libera a reserva. |
| Timeout pós-envio, estado desconhecido ou dados incompatíveis | Marcar resultado incerto, consultar e alertar. |
| Estorno, disputa ou chargeback após aprovação | Registrar ocorrência financeira própria e reconciliar. Preservar o resultado original da saga. |

**Cartão.** Enviar [`payment_type=credit`](https://docs-api.iopay.com.br/#41e4f5a9-bff7-40ac-b793-e0d5aa9e58e8), `id_card` explícito, itens, descrições e parcelas. Homologar captura imediata quando permitida. Com [antifraude](https://docs-api.iopay.com.br/#ced1492c-c8d9-4400-ba15-68bdd1cdb932), alinhar a sessão do comprador no navegador com `antifraud_sessid` e validar dados exigidos para consumo presencial, sem endereços fictícios. Não usar a sessão do leitor do Bar. Confirmar como tratar Ficha lida depois da expiração da sessão. [Captura manual](https://docs-api.iopay.com.br/#5cc88eba-6eae-4a9c-be44-ab1037648521) só para pré-autorização compatível com o plano.

**Pix.** Criar com [`payment_type=pix`](https://docs-api.iopay.com.br/#3b603faa-c505-4b60-9705-95092f319640). Exibir QR de pagamento e copia e cola em consulta privada do titular. Distinguir esse QR da Ficha de consumo. A referência indica 15 minutos de validade. Usar `payment_method.expiration_date` confirmado na homologação. O texto e o exemplo divergem sobre `pix_qrcode_url`, `key` e `qr_code`. Testar o formato real, pagamento no limite e expiração sem presumir quitação pelo relógio. O sandbox devolve dados fixos de Pix. Simular transições e exigir confirmação controlada antes da expansão.

**Estorno e split.** A [rota de estorno](https://docs-api.iopay.com.br/#f81a0263-36c4-43b3-a695-7809ea28f36b) documenta cartão capturado ainda não liquidado e pago. Controlar idempotência, soma dos estornos parciais e autorização do operador. Homologar a devolução Pix separadamente. Se houver [split](https://docs-api.iopay.com.br/#fb66aa5f-99e3-43ae-a119-d73b17eeab84), validar permissão, recebedores aprovados, regra fixa ou percentual, arredondamento, tarifas, chargeback e valor líquido por participante. Falha na regra bloqueia a venda com split.

**Aceite** — repetir uma venda de teste de R$ 12,60 em cenários separados. O pedido deve registrar 1.260 centavos, a requisição deve enviar `amount=1260` e a resposta decimal `"12.60"` deve conciliar exatamente. Comprovar um único débito na aprovação, zero na recusa e nenhuma confirmação de estoque na pré-autorização. Registrar IDs e horários sanitizados para cada cenário.

## 5. Liberar o piloto e operar

- **Antes de implementar mudanças arquiteturais**, registrar em ADR o executor de cobranças, a exposição do webhook, a estratégia de carteira e a migração do checkout. Evoluir os arquivos em `repos/contracts/proto/` e gerar os contratos pelo script da raiz. Preservar os adapters em `payment` e o domínio independente da IO Pay.
- **Antes de dinheiro real**, verificar [US-21 a US-24, US-25, US-28 e US-29](../backlog/README.md) com autenticação, preços, estoque, publicação durável e concorrência. Rodar os testes de contrato, integração e ponta a ponta e os gates do CI. Comparar a soma dos pedidos, cobranças e estornos por Seller com o extrato da IO Pay.
- **Na migração do checkout**, seguir a [US-30](../backlog/US-30-webclient-no-fluxo-eda.md) preservando a leitura da Ficha. Usar consulta autenticada e atualização em tempo real autorizada por titular. Mostrar pagamento pendente, aprovado aguardando estoque, pedido concluído e falha. A confirmação de pagamento sozinha não conclui o pedido.
- **Na estreia**, habilitar um Bar, um Seller, um meio e um teto de valor acordado. Acompanhar pagamentos incertos e sua idade, erros de assinatura, atraso de webhook, pedidos pagos sem estoque confirmado e diferenças de conciliação. Financeiro revisa pendências diariamente. Engenharia atende alertas de duplicidade e divergência de recebedor imediatamente.
- **Para interromper**, desligar novas cobranças por meio e Seller, manter consultas, webhooks e compensações ativos e preservar a origem de cada pedido. Nunca reenviar ao legado um pedido já submetido à IO Pay. Expandir somente após reconciliar todas as vendas do piloto e demonstrar a recuperação de uma falha.
