# ADR-017 — Saldo na wallet e método de pagamento na saga

**Status:** Aceito

## Contexto

Até a US-32 o `payment` cobrava todo pedido pelo gateway configurado, sem saber se o cliente escolheu saldo ou cartão ([ADR-015](./ADR-015-compra-do-webclient-pelo-eda.md), decisão 4). A wallet ([ADR-008](./ADR-008-payment-wallet-sync.md)) guardava cartões e a preferência, mas ficava fora da saga e não tinha saldo: o `walletInfo` devolvia 0 fixo. A recarga por PIX, que cria saldo, é da US-33.

## Decisão

1. **O método é escolhido na ficha e congelado nela**, como o preço ([ADR-016](./ADR-016-ficha-no-order-e-leitura-pelo-operador.md)). `CreateFicha` aceita `payment_method` (`BALANCE` ou `CARD`) e `card_id`; o pedido criado na leitura herda os dois. Parcelas só no cartão: `BALANCE` com mais de 1 parcela é recusado.
2. **`order.payment-requested` leva `paymentMethod` e `cardId`, opcionais.** Só esse comando: os outros comandos da saga não mudam. Mudança aditiva, `eventVersion` 1.
3. **Sem método no comando, o caminho é o de antes** (gateway sem cartão, sem ler a wallet). Vale para pedidos do `createOrder`, fichas antigas e mensagens em voo no deploy. A US-32 previa cair no método padrão da wallet; isso foi rejeitado porque um cartão padrão ainda não autenticado ou um saldo padrão zerado passariam a falhar pedidos que hoje são aprovados.
4. **Saldo na wallet, com extrato.** `CustomerWallet.balanceInCents` e `WalletLedgerEntry` (débito ou crédito, um débito por pedido). O débito é um update condicional (`balance >= valor`) na mesma transação do `Payment` e do outbox, depois do lock por pedido e do dedupe por `eventId`. Dois pedidos do mesmo cliente serializam na linha da wallet; nenhum deixa o saldo negativo. A migration ainda põe `CHECK` de saldo não negativo e de valor positivo no extrato, como rede de segurança: o update condicional nunca os viola, e o `payment` recusa saldo com total zero antes de debitar.
5. **Cartão:** o `payment` procura o cartão na wallet do cliente do pedido. Cobrável = existe, não está bloqueado e está autenticado. O token do cartão vai ao gateway e nunca a log.
6. **Pedido de pagamento velho não é cobrado de novo.** Com método explícito, o `payment` recusa (`payment.failed`, `Stale payment request`) o comando cujo `createdAt` é mais velho que `PAYMENT_MAX_REQUEST_AGE_MS` (padrão 5 min, bem abaixo dos 10 min do `SAGA_TIMEOUT_MS`). No cartão velho, antes de recusar, o `payment` consulta o gateway pela chave do pedido: se ele já decidiu (um retry depois da cobrança), vale a decisão dele; a idade só impede uma autorização nova. As outras recusas (cartão inexistente, bloqueado, não autenticado, método inválido) não consultam o gateway. Isso **reduz**, não elimina, a cobrança de pedido falhado: o limite cobre o atraso na entrada do `payment`, não na saída. Se o `payment.approved` atrasar depois do commit (broker ou `order` fora por mais que a folga), o watchdog falha o pedido com o saldo já debitado; o `order` registra isso como `warn` (`TERMINAL_FAILED`/`UNEXPECTED_STEP` em `payment.approved`) para reconciliação manual.
7. **Falhas viram `payment.failed`, nunca exceção:** `Insufficient balance`, `Card not found`, `Card not authenticated`, `Card blocked`, `Invalid payment method`, `Stale payment request`. O `order` compensa como em qualquer recusa (libera o estoque).
8. **Crédito em dev** por CLI (`bun run --cwd repos/payment wallet:credit <customerId> <cents>`), com `ALLOW_DEV_CREDIT=1` e fora de `NODE_ENV=production`, pelo mesmo caso de uso de crédito que a US-33 vai usar.

## Consequências

- A wallet participa da saga: o débito do saldo é um efeito do `payment` dentro da transação do pagamento. O resto do ADR-008 (cartão e preferência síncronos, sem outbox) continua.
- **Ordem de deploy:** `payment` → `order` → `api-gateway` → webclient. Um `payment` antigo ignora o método e aprovaria pelo gateway um pedido de saldo sem debitar; um `order` antigo ignora o campo novo do `CreateFicha` (proto3) e a ficha nasceria sem método.
- `PAYMENT_MAX_REQUEST_AGE_MS` (payment) precisa ficar bem abaixo de `SAGA_TIMEOUT_MS` (order); nada confere isso em runtime, só os comentários dos `.env.example`.
- A falta de saldo ou um cartão inválido só aparecem depois da leitura no balcão, com o estoque já reservado e logo liberado. O webclient deve conferir o saldo pelo `walletInfo` antes de gerar a ficha (US-32, parte 2).
- Continua sem estorno: um pedido que falha depois do pagamento aprovado não devolve o saldo nem o cartão. No saldo o estorno seria um crédito local no extrato, barato: fica como follow-up.
- Limitações herdadas: o `AuthenticateCard` é stub (em produção qualquer valor autentica) e a validade do cartão não é checada.
- Rejeitado: o `order` validar cartão ou saldo por gRPC no `createFicha` (segunda chamada síncrona entre domínios, contra o [ADR-011](./ADR-011-catalogo-no-inventory-leitura-sincrona.md)); somar o extrato para obter o saldo (cada débito leria o extrato e a concorrência exigiria lock de qualquer jeito); método nos quatro comandos da saga (o `cardId` iria para o `inventory` sem uso).
