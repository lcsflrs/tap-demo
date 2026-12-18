# ADR-014 — Estoque real no `inventory`

**Status:** Aceito

## Contexto

A reserva do `inventory` era decidida por `Math.random() >= 0.15`. Não havia saldo por produto, `confirm` e `release` só mudavam o status da reserva, e não havia como dar entrada de estoque (US-29).

## Decisão

1. **Agregado `StockItem` por `(shopId, productId)`.**
   - Guarda `onHand`, `reserved` e `version`; `available = onHand - reserved`.
   - Invariante `0 <= reserved <= onHand`, reforçada por CHECKs na tabela `StockItem`, cuja chave estrangeira aponta para a `ShopOffer`.
   - Rejeitado: um agregado de estoque por loja, com contenção alta em toda reserva.
2. **Reserva tudo ou nada, com lock ordenado.**
   - Na transação do handler, as linhas de estoque dos produtos do pedido são travadas com `SELECT ... FOR UPDATE` em ordem de `productId`, o que evita deadlock entre pedidos multi-item.
   - Se todos os produtos têm saldo, todos são reservados. Se algum não tem (ou não tem linha de estoque), nada é tocado e a reserva nasce `FAILED`.
   - Dois pedidos pelo último item: o segundo espera o lock, vê saldo zero e falha.
   - O `UPDATE` também confere `version`. Com o lock, a checagem é defensiva.
3. **Confirmar e liberar movem saldo uma única vez.**
   - A reserva muda de `RESERVED` para `CONFIRMED`/`RELEASED` por um `UPDATE` condicional ao status. Só quem fez a transição move o saldo: confirmar baixa `onHand` e `reserved`; liberar devolve `reserved`.
   - Reentrega, reemissão do watchdog (US-12) e confirm/release concorrentes não movem saldo de novo.
   - Reservas anteriores a esta decisão (`shopId` nulo) só mudam de status.
4. **Motivo de falha estruturado.** `inventory.failed` ganha campos opcionais `code` (`OUT_OF_STOCK` ou `SIMULATED`), `productId`, `requested` e `available`. A mudança é aditiva e mantém a versão 1. O `reason` em texto não traz o saldo, porque vira o `failureReason` visível ao cliente.
5. **Entrada e ajuste de estoque.**
   - O comando `AdjustStock` aplica um delta ao `onHand` e emite `inventory.stock-adjusted`.
   - A entrada é a mutation `adjustStock` do GraphQL do próprio `inventory`, habilitada só com `INVENTORY_ADMIN_TOKEN` e o header `x-inventory-admin-token`. Exige `idempotencyKey`, deduplicada como evento de entrada: a janela é a retenção de `ProcessedInboundEvent` (`RETENTION_PROCESSED_INBOUND_DAYS`, 14 dias por padrão).
   - O gateway não expõe a mutation. A porta 4004 deve ficar em rede interna: o serviço escuta em todas as interfaces e o token trafega em HTTP puro.
   - A chave não fica ligada ao conteúdo: repetir a chave com outro produto ou delta devolve `applied: false` sem aplicar nada. O cliente deve gerar uma chave nova por ajuste.
   - Rejeitados: gRPC (o do `inventory` é só de leitura, ADR-011) e script de linha de comando (subiria consumers e outbox).
6. **Simulação só por flag.** `INVENTORY_SIMULATE_FAILURE_RATE` (0 a 1, padrão 0) sorteia falhas `SIMULATED` antes de tocar no saldo.
7. **Event store com mais de um agregado.** O FK de `InventoryDomainEvent.aggregateId` para `InventoryReservation` sai, porque `inventory.stock-adjusted` pertence ao `StockItem` (id `"<shopId>:<productId>"`). O kernel já grava `aggregateType`.

## Consequências

- Os eventos do `StockItem` cobrem só o ajuste. Reservar, confirmar e liberar mudam o saldo sem evento no stream dele; o fato fica nos eventos da reserva.
- `inventory.stock-adjusted` só tem o `realtime` como leitor e entra em `OUTBOX_OPTIONAL_ROUTING_KEYS`. Quem já tem `.env` precisa acrescentar a key.
- Depois de `bun run db:migrate`, é preciso rodar `bun run db:seed` de novo: sem linhas de estoque, todo pedido falha com `OUT_OF_STOCK`.
- Um produto muito vendido serializa as reservas na linha dele. A capacidade sob carga não foi medida.
- Os testes de concorrência com Postgres são gate local (`OUTBOX_IT_DATABASE_URL`), como os demais testes de integração.
