# ADR-018 — CPF e telefone do cliente no auth

**Status:** Aceito

## Contexto

Depois do login, o webclient pede CPF e telefone ao cliente e os enviava ao legado (`POST /signin/pendent-data`, [ADR-015](./ADR-015-compra-do-webclient-pelo-eda.md), decisão 5). O `auth` ([ADR-007](./ADR-007-auth-identity-sync.md)) já devolvia `status` e `pendent` no login, mas criava todo usuário como `READY` e não guardava os dados: o modal nunca abria pelo login do EDA. A US-33a traz esses dados para o `auth`.

## Decisão

1. **CPF e telefone ficam no `User` do `auth`**, só os 11 dígitos, em texto. Não vão para log nem para mensagem de erro. Não são cifrados: a iopay precisa do CPF real do comprador.
2. **Um CPF por conta.** Índice único em `User.document`; NULL não conflita, então vários usuários sem CPF convivem. Uma corrida entre duas contas é decidida pelo índice.
3. **O status é derivado dos dados.** Falta CPF ou telefone → `PENDENT`, e `pendent` lista o que falta (`document`, `phone`). Vale no login, no JWT e na resposta da rpc nova. A coluna `status` é gravada em sincronia, mas não decide nada: um `auth` velho na janela de deploy criando usuário `READY` sem dados não quebra, e o novo o trata como pendente. Não há `CHECK` de `READY` no banco por isso. Há `CHECK` de formato (11 dígitos) nas duas colunas.
4. **Usuários existentes sem CPF ou telefone viram `PENDENT`** (backfill na migration) e completam o cadastro no próximo login. Vale também para operadores do balcão.
5. **Rpc nova `AuthService.SubmitPendentData(user_id, document, phone)`**, que devolve `SignInResponse` com token novo (o JWT carrega `status`). O gateway expõe a mutation `submitPendentData`, autenticada, com o id do usuário tirado do token. Validação no servidor igual à do webclient: CPF com dígitos verificadores, telefone com 11 dígitos.
6. **A gravação é condicional:** só grava enquanto falta algum dado. Reenviar os mesmos dados é idempotente. Dados diferentes num cadastro concluído são recusados (`FAILED_PRECONDITION`).
7. **Erros com código estável no gateway:** CPF de outra conta → `DOCUMENT_TAKEN`; cadastro já concluído → `ALREADY_COMPLETED`; dado inválido → `INVALID_PENDENT_DATA`; usuário do token que não existe mais → `UNAUTHENTICATED`. Em `ALREADY_COMPLETED` e `UNAUTHENTICATED` o webclient descarta a sessão salva e pede novo login: o token pendente não vale mais, e só um login novo traz o status READY.
8. **Sem evento:** o `auth` segue síncrono, sem broker nem outbox (ADR-007).

## Alternativas consideradas

- **Guardar no `payment`**, que já pede o CPF do titular do cartão. Rejeitada: são dados de identidade, e o titular do cartão pode ser outra pessoa.
- **`CHECK` de `READY` exige CPF e telefone.** Rejeitada: com o `auth` velho ainda no ar depois da migration, todo primeiro login falharia.

## Consequências

- **Deploy:** migration do `auth` → `auth` → api-gateway → webclient, juntos. Até o webclient novo subir, o modal antigo grava no legado e o cliente volta a ver o modal a cada login.
- **Todo usuário existente vê o modal** uma vez.
- **O CPF sai do localStorage do webclient**, e o CPF do titular deixa de vir pré-preenchido no cadastro de cartão.
- **Risco aceito:** com o CPF único, uma conta autenticada pode sondar se um CPF já está em uso, ou ocupar o CPF de outra pessoa (não há prova de posse). Não há limite de tentativas nesta versão.
