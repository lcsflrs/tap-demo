# Receita — Replay manual a partir da DLQ

Quando uma mensagem esgota as tentativas de retry (ou é poison), o kernel a
preserva na fila terminal `tap-eda.dlq`. Não há replay automático — reprocessar
o que já falhou N vezes costuma amplificar o incidente. Este procedimento é
manual e intencional.

## Pré-requisitos

- RabbitMQ Management UI em `http://localhost:15672` (guest/guest em dev) **ou**
  `rabbitmqctl` / `rabbitmqadmin` no host do broker.
- Entendimento da causa: ler o log de erro do serviço (toda ida à DLQ é logada
  com `eventId`, `eventType`, `correlationId`, tentativas e causa) e os headers
  `x-tap-*` da mensagem.
- Serviços de domínio no ar (`order`, `payment`, `inventory`) com a topologia
  de retry já declarada.
- Mensagem mais nova que `RETENTION_PROCESSED_INBOUND_DAYS` (14 dias por
  padrão). Depois disso o dedupe por `eventId` já foi purgado ([ADR-010](../adr/ADR-010-retencao-de-tabelas-de-infraestrutura.md)),
  e uma reentrega de algo já processado roda de novo: confira o efeito antes.

## Headers úteis na mensagem da DLQ

| Header | Significado |
|---|---|
| `x-tap-event-id` | `eventId` do envelope (quando parseável) |
| `x-tap-event-type` | Routing key de negócio original |
| `x-tap-correlation-id` | Correlação do fluxo |
| `x-tap-origin-queue` | Fila de trabalho que esgotou as tentativas |
| `x-tap-original-routing-key` | Routing key usada na publicação original |
| `x-tap-attempt` | Tentativas já feitas antes da DLQ |
| `x-tap-dlq-reason` | `retries-exhausted` ou `indeterminate` (poison via `nack` pode não ter este header; use `x-death`. O fallback do `indeterminate`, quando a DLX não aceita a publicação, também chega sem ele) |
| `x-tap-error` | Mensagem de erro truncada |
| `x-death` | Array do RabbitMQ com histórico de dead-letter (fila, motivo, contagem) |

## Inspecionar

1. Management UI → Queues → `tap-eda.dlq` → Get messages (Ack mode: **Nack
   message requeue true** para só olhar, ou **Ack** se for remover).
2. Confirme `health.dlqDepth` no GraphQL do `order` / `payment` / `inventory`
   / `realtime` (e no agregado `servicesHealth` do realtime).

## Replay (uma mensagem)

Só faça replay depois de corrigir a causa (schema, bug, env, Postgres, etc.).

### Motivo `indeterminate` (pagamento com resultado incerto)

O `payment` mandou a autorização ao gateway e não recebeu resposta. A cobrança pode ter acontecido. Antes do replay:

1. Confira o passo da saga do pedido. O `orderId` está no `payload` da mensagem (`payload.orderId`). O GraphQL não expõe o passo; leia no banco: `SELECT status, "sagaStep" FROM orders."Order" WHERE id = '<orderId>'`. Faça o replay **só** se `sagaStep` for `AWAITING_PAYMENT`: o handler consulta o gateway pela chave do pedido antes de autorizar e converge sem cobrar de novo. Isso depende de o gateway guardar as decisões: o simulador atual (`FakePaymentGateway`) as guarda só enquanto o processo vive. Depois de um restart (ou numa réplica que não viu o timeout) ele autoriza de novo a mesma chave, com a mesma decisão, e a falha injetada por `FAKE_GATEWAY_FAILURE` dispara de novo: desligue-a antes do replay. Com cartão da wallet ([ADR-017](../adr/ADR-017-saldo-e-metodo-de-pagamento-na-saga.md)) vale o mesmo: o handler consulta o gateway antes de olhar a idade do comando, então um replay depois de `PAYMENT_MAX_REQUEST_AGE_MS` converge para a cobrança feita; sem decisão no gateway, vira `payment.failed` (`Stale payment request`) e o estoque é liberado.
2. Em qualquer outro passo, **não** faça o replay. O status `PROCESSING` não basta: depois de `SAGA_TIMEOUT_MS` o watchdog leva o pedido de `AWAITING_PAYMENT` para `AWAITING_RELEASE`, ainda `PROCESSING`, e o `order` ignora `payment.approved` fora de `AWAITING_PAYMENT`. O pedido termina `FAILED` com a cobrança feita. Consulte o gateway e, se a cobrança foi aprovada, estorne por lá. Depois, tire a mensagem da DLQ (Get com Ack mode "Ack message") sem republicar.

A janela para agir é `SAGA_TIMEOUT_MS` (default 10 min) desde o início do passo de pagamento.

### Opção A — Management UI

1. Get message da `tap-eda.dlq` com **Ack mode: Ack message** (remove da DLQ).
2. Copie o **payload** (corpo JSON do envelope).
3. Publish message no exchange `tap-eda.events` com:
   - **Routing key** = valor de `x-tap-original-routing-key` (ou
     `x-tap-event-type` / `eventType` do corpo).
   - **Payload** = corpo original intacto.
   - **Properties**: `content_type = application/json`.
   - **Não** copie `x-tap-attempt` — o replay deve começar do zero.

A mensagem cai nas filas ligadas àquela routing key (incluindo a de origem). O
handler deduplica por `eventId`: se o efeito já tinha sido commitado antes da
falha, o `ProcessedInboundEvent` faz no-op; se a transação do handler fez
rollback, a marca de dedupe saiu junto e o efeito roda de novo.

### Opção B — `rabbitmqadmin` / script

O script abaixo move mensagens às cegas. **Não** o use enquanto a DLQ tiver mensagens com `x-tap-dlq-reason: indeterminate`: inspecione a fila antes (Opção A, Ack mode "Nack message requeue true") e trate essas uma a uma, como descrito acima.

```bash
# Exemplo: mover N mensagens da DLQ de volta ao exchange principal.
# Ajuste vhost/credenciais conforme o ambiente.
rabbitmqadmin get queue=tap-eda.dlq count=1 ackmode=ack_requeue_false -f raw_json \
  | jq -c '.[] | {routing_key: (.properties.headers["x-tap-original-routing-key"] // .payload | fromjson | .eventType), payload: .payload}' \
  | while read -r row; do
      rk="$(echo "$row" | jq -r .routing_key)"
      body="$(echo "$row" | jq -r .payload)"
      rabbitmqadmin publish exchange=tap-eda.events routing_key="$rk" \
        payload="$body" properties='{"content_type":"application/json"}'
    done
```

## O que **não** fazer

- ❌ Reprocessar em loop sem inspecionar a causa (amplifica incidente).
- ❌ Publicar de volta na fila de retry (`tap-eda.retry.*`) — use o exchange
  principal com a routing key de negócio.
- ❌ Alterar o `eventId` do envelope no replay — quebra o dedupe e a
  rastreabilidade.
- ❌ Esperar que o `realtime` "corrija" estado: ele é fan-out ao vivo e não
  re-tenta (`retryPolicy: false`).

## Verificação pós-replay

1. `health.dlqDepth` diminuiu (ou zerou).
2. `eventTimeline(correlationId)` / estado do agregado mostram a transição
   esperada.
3. Nenhum novo erro recorrente nos logs do consumidor da fila de origem.

## Migração de filas (quando a topologia muda)

Argumentos de fila (`x-dead-letter-exchange`, TTL) são imutáveis. Redeclarar
com args diferentes causa `PRECONDITION_FAILED` (406).

- **Dev (o compose guarda o RabbitMQ no volume `rabbitmq-data`):** `docker compose rm -sf rabbitmq`, `docker volume rm <projeto>_rabbitmq-data` e `bun run dev:up`. Isso apaga também a DLQ.
- **Ambiente persistente:** parar consumidores →
  `rabbitmqctl delete_queue <fila-de-trabalho>` (e `tap-eda.retry.*` se os
  delays mudaram) → subir o serviço (ele redeclara a topologia).
