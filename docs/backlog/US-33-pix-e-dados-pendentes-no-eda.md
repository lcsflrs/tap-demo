# US-33 — Recarga por PIX e dados pendentes do cadastro no EDA

**Tier:** 5 (produto)
**Tipo:** Integração
**Origem:** [ADR-015](../adr/ADR-015-compra-do-webclient-pelo-eda.md), decisão 5

---

## Como funciona hoje (legado)

- **Recarga por PIX** ([`AddBalanceModal.tsx`](../../repos/webclient/src/features/payment/ui/AddBalanceModal.tsx)): o webclient chama `POST /payment/pix-transactions` com o valor em centavos, mostra o copia-e-cola/QR devolvido e consulta `POST /payment/get-pix-status` até o pagamento. O saldo creditado fica no legado.
- **Dados pendentes** ([`PendentDataModal.tsx`](../../repos/webclient/src/features/auth/ui/PendentDataModal.tsx)): depois do login Google, o webclient pede CPF e telefone (11 dígitos, CPF validado no cliente) e envia em `POST /signin/pendent-data`.

## Como vai funcionar

1. **PIX no `payment`:** criar a cobrança PIX no provedor, guardar a transação na wallet e creditar o saldo quando o provedor confirmar (webhook ou consulta), uma única vez por transação. O gateway expõe criar a recarga e consultar o status.
2. **Dados pendentes no `auth`:** CPF e telefone no cadastro do cliente, com validação no servidor. O login informa se faltam dados.
3. O webclient deixa de chamar o legado: saem `axios`, `tap-api.ts` e `VITE_TAP_API_URL`.

## Andamento

- **US-33a (feita):** dados pendentes no `auth` ([ADR-018](../adr/ADR-018-dados-do-cadastro-no-auth.md)). Atende o critério 2. O webclient já não chama `POST /signin/pendent-data`.
- **US-33b (aberta):** recarga PIX no `payment` (porta `PixGateway`, stub em dev, crédito único por transação na consulta `GetPixStatus`) e remoção de `axios`, `tap-api.ts` e `VITE_TAP_API_URL`. Atende os critérios 1 e 3.

## Critérios de aceite

1. Uma recarga paga credita o saldo uma única vez.
2. O cliente sem CPF/telefone é levado a completar o cadastro, e os dados ficam no `auth`.
3. O webclient funciona sem `VITE_TAP_API_URL`.
