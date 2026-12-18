# ADR-010 — Retenção das tabelas de infraestrutura; event store sem purga

**Status:** Aceito

## Contexto

`MessageOutbox`, `ProcessedInboundEvent`, `EmailOtp` e os event stores (`*DomainEvent`) crescem a cada evento ou pedido de código, e nada os limpava. Cada tabela tem um papel diferente:

- `MessageOutbox` `PUBLISHED` já foi entregue, mas é a fonte da query `eventTimeline` de cada serviço (debug de fluxo e histórico do pedido no webclient).
- `ProcessedInboundEvent` é o dedupe do ADR-005: apagar um `eventId` antes de uma reentrega tardia permite reprocessá-la.
- `EmailOtp` só importa enquanto o código é válido.
- O event store é o registro de auditoria dos agregados.
- `MessageOutbox` `FAILED` espera intervenção humana.

## Decisão

1. Um job de retenção no kernel (`RetentionModule`) apaga em lotes curtos, um `DELETE` por lote, com `FOR UPDATE SKIP LOCKED`: réplicas não disputam o mesmo lote e o job nunca espera linhas que outra transação segura.
2. Janelas por env, com defaults conservadores:
   - outbox `PUBLISHED`: 30 dias depois de publicada. A `eventTimeline` cobre só essa janela.
   - `ProcessedInboundEvent`: 14 dias. A janela precisa ser maior que o maior intervalo entre a primeira entrega e uma reentrega: retry automático (5 s + 30 s + 5 min) mais o tempo até um replay humano da DLQ. Uma mensagem mais velha que a janela, devolvida da DLQ, é processada de novo.
   - `EmailOtp`: 1 dia depois de expirar.
3. Event store **não** é purgado: é auditoria, e o volume atual não justifica arquivamento nem particionamento.
4. `FAILED` **não** é purgado: o job loga a contagem, e o health já a expõe (`outboxFailed`). Elas saem por [replay](../recipes/replay-outbox-failed.md).

## Alternativas consideradas

- **Particionar ou arquivar por data:** fica para quando o volume justificar.
- **Advisory lock por job:** `SKIP LOCKED` já impede o trabalho duplicado, sem segurar uma sessão do pool.
- **Mover a `eventTimeline` para o event store:** muda o contrato de leitura e perde os comandos, que só existem na outbox.

## Consequências

- O histórico de eventos de pedidos mais velhos que a janela da outbox volta vazio.
- Replay de DLQ além da janela do dedupe exige conferir antes se o efeito já aconteceu.
- `EmailOtp` não tem índice só em `expiresAt`: o `DELETE` com `LIMIT` faz seq scan, aceitável para uma tabela pequena.
- Vazão máxima por execução: `RETENTION_BATCH_SIZE × RETENTION_MAX_BATCHES_PER_RUN`. Quando bate o teto, a próxima execução vem em `RETENTION_CATCHUP_DELAY_MS`.
