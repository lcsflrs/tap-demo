# US-32 — Método de pagamento (saldo ou cartão) na saga

**Tier:** 5 (produto)
**Tipo:** Integração / pagamento
**Depende de:** US-30b
**Origem:** [ADR-015](../adr/ADR-015-compra-do-webclient-pelo-eda.md), decisão 4
**Status:** Parcial (parte 1, backend, feita; [ADR-017](../adr/ADR-017-saldo-e-metodo-de-pagamento-na-saga.md))

---

## Contexto

- **Hoje:** o cliente escolhe saldo ou cartão no webclient. O `create-order` legado cobra no método escolhido; com saldo, o webclient confere antes se o saldo cobre o total.
- **No EDA:** o `payment` cobra pelo gateway de pagamento configurado (`approve-payment.handler.ts`), sem saber o método. A wallet (saldo, cartões, método padrão) já existe no `payment` (ADR-008), mas não participa da saga.

## Como vai funcionar

1. O pedido carrega o método escolhido (saldo ou cartão, e qual cartão) desde a ficha.
2. `order.payment-requested` leva o método. É mudança de payload aditiva, com o campo opcional. Sem método, o caminho é o do gateway de antes, sem cair no método padrão da wallet ([ADR-017](../adr/ADR-017-saldo-e-metodo-de-pagamento-na-saga.md), decisão 3).
3. O `payment` debita o saldo da wallet ou cobra o cartão no gateway, com a mesma idempotência de hoje. Saldo insuficiente vira `payment.failed` com motivo claro.

## Critérios de aceite

1. Pagar com saldo debita a wallet uma única vez, mesmo com reentrega.
2. Pagar com cartão cobra o cartão escolhido.
3. Saldo insuficiente falha o pedido e libera o estoque.
