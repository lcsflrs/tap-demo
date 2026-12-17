# ADR-005 — Entrega at-least-once com dedupe por `eventId`

**Status:** Aceito

## Contexto

O sistema usa RabbitMQ com exchange topic `tap-eda.events`. Mensageria assíncrona não garante entrega exatamente uma vez nem ordenação global entre routing keys diferentes. Handlers precisam de estratégia explícita de entrega e idempotência.

## Decisão

**Publicação:** Transactional Outbox — handler grava no event store e na `MessageOutbox` na mesma transação Prisma; `OutboxWorkerService` é o único que publica no broker.

**Consumo:** at-least-once do broker + dedupe por `eventId` via tabela `ProcessedInboundEvent`, gravada na **mesma transação** do handler de domínio. O kernel implementa a cadeia de retry com backoff e DLQ terminal (`tap-eda.dlq`): erro transitório republica numa fila de retry por nível e volta à fila de origem; poison (`PoisonMessageError` / JSON inválido) vai direto para a DLQ; resultado incerto (`IndeterminateOutcomeError`, US-20) também, com `x-tap-dlq-reason: indeterminate`, porque re-tentar às cegas pode repetir um efeito externo. O dedupe usa `ON CONFLICT DO NOTHING`, para que a duplicata não aborte a transação. Isso torna a garantia at-least-once verdadeira também na última milha — antes, `nack(requeue=false)` sem DLX descartava o evento.

O `eventId` é reutilizado em todo o caminho: `DomainEvent` → event store → `MessageOutbox.envelope.eventId` → mensagem no broker → header `x-tap-event-id` na republicação/DLQ.

## Alternativas consideradas

| Alternativa | Por que foi descartada |
|-------------|------------------------|
| Publicar direto no RabbitMQ no handler | Perde atomicidade com persistência; evento pode ser publicado sem commit ou commit sem publicação |
| Exactly-once no broker | RabbitMQ não oferece; exigiria broker diferente ou protocolo mais complexo |
| Dedupe por `(correlationId, eventType)` | Colisão possível; `eventId` é UUID único por evento |
| Sem dedupe (confiar no broker) | Redelivery após falha do consumer causa efeitos duplicados |
| Retry via re-publicação no exchange principal | Redistribuiria o evento para todas as filas da routing key (ex.: `realtime` re-exibiria); a volta usa a default exchange com routing key = nome da fila de origem |

## Consequências

- **Positivas:** modelo didático claro; idempotência verificável (M5 do playbook E2E); alinhado com práticas de EDA em produção; falhas transitórias de DB/rede não apagam eventos de negócio; DLQ observável via `health.dlqDepth`.
- **Negativas:** consumidores **precisam** implementar dedupe (ainda mais crítico com retry); ordenação **não** é garantida entre routing keys distintas; `realtime` não deduplica nem re-tenta (fan-out ao vivo; responsabilidade do cliente); filas existentes precisam ser recriadas ao mudar args (`PRECONDITION_FAILED`).
- **Gatilho de revisão:** se o timeout do watchdog (US-12) for menor que o orçamento total de retry; se idempotência determinística no pagamento (US-20) alterar a interação com redelivery.

## Nota (US-25, publicação durável e roteável)

O publish do outbox é persistente e usa `mandatory`: sem nenhuma fila ligada, o broker devolve a mensagem e a linha continua `PENDING`, com backoff, até a fila aparecer ou a linha passar de `OUTBOX_UNROUTABLE_MAX_AGE_MS` (aí vai a `FAILED` e o watchdog da saga pode compensar). `PUBLISHED` passa a significar "persistida em pelo menos uma fila", com uma exceção: o `realtime` liga uma fila efêmera em `#`, então com ele no ar a falta da fila de um consumidor que nunca subiu não é detectada. Fatos sem consumidor nomeado ficam em `OUTBOX_OPTIONAL_ROUTING_KEYS`. Provisionar a topologia no deploy fecha a exceção (follow-up).

## Nota (US-13, várias réplicas do worker)

Com o claim (`CLAIMED`, `claimedBy`, `claimedAt`), várias réplicas do mesmo serviço publicam a mesma outbox sem duplicar linhas no caminho normal. A semântica continua at-least-once: o reaper re-publica uma linha cujo claim envelheceu (réplica morta, ou `PUBLISHED` que não gravou), e o consumidor segue deduplicando por `eventId`.

- **Ordem:** garantida dentro de um `correlationId`, também entre réplicas, enquanto nenhuma linha do fluxo vira `FAILED`: o claim só segura a continuação de uma linha `CLAIMED`, então o replay de uma `FAILED` sai depois das seguintes. Por `aggregateId` só dentro do lote de uma réplica: dois fluxos sobre o mesmo agregado podem sair por réplicas diferentes fora de ordem. Não há garantia entre fluxos distintos.
- **Deploy:** a migration `outbox_claim` precisa estar aplicada antes de subir o código novo, e réplicas com o worker antigo (sem claim) não podem rodar junto com as novas: o worker antigo lê só `PENDING` e não respeita o claim. Faça o rollout de uma vez, ou desligue `OUTBOX_WORKER_ENABLED` nas antigas.
