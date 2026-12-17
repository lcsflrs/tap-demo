# Replay de linhas FAILED da outbox

Use quando `health.outboxFailed` de um serviço for maior que zero. Uma linha `FAILED` esgotou `OUTBOX_MAX_ATTEMPTS` ao publicar no broker, ou ficou sem fila ligada (`lastError` começa com `No queue bound`) por mais de `OUTBOX_UNROUTABLE_MAX_AGE_MS`, e o worker não a toca mais. No segundo caso, suba antes o consumidor que declara a fila: a idade conta do `createdAt`, então uma linha devolvida a `PENDING` sem a fila existir volta a `FAILED` na primeira tentativa.

Confira também se o pedido do fluxo (`correlationId`) ainda está `PROCESSING`. O watchdog da saga não espera linhas `FAILED`: depois de `SAGA_TIMEOUT_MS` o pedido pode já ter falhado, e o replay entregaria um comando tardio. Nesse caso, não devolva a linha.

Antes de tudo, corrija a causa (broker fora, permissão no exchange, envelope inválido). Sem isso a linha volta a `FAILED`.

## 1. Inspecionar

Troque `<schema>` pelo schema do serviço: `orders`, `payment`, `inventory` ou `partner`.

```sql
SELECT id, "routingKey", attempts, "lastError", "correlationId", "createdAt"
  FROM "<schema>"."MessageOutbox"
 WHERE status = 'FAILED'
 ORDER BY "createdAt";
```

## 2. Devolver à fila

O worker publica de novo no ciclo seguinte. O consumidor deduplica por `eventId`, então uma linha que chegou a ser entregue não tem efeito duplicado.

```sql
UPDATE "<schema>"."MessageOutbox"
   SET status = 'PENDING', attempts = 0, "lastError" = NULL,
       "claimedBy" = NULL, "claimedAt" = NULL
 WHERE status = 'FAILED'
   AND id IN ('<id-1>', '<id-2>');
```

Para devolver todas, tire a condição `id IN (...)`. As linhas devolvidas saem por `createdAt`, mas depois das mensagens do mesmo fluxo que já foram publicadas enquanto elas estavam `FAILED`: o consumidor precisa tolerar essa chegada fora de ordem.

## 3. Conferir

`health.outboxFailed` volta a zero e `health.outboxStalePending` não sobe. Se subir, o worker não está conseguindo publicar: veja os logs do serviço.

## Reverter a US-13 (claim)

Só se for preciso voltar ao worker sem claim. Pare todas as réplicas, devolva os claims e suba o código antigo:

```sql
UPDATE "<schema>"."MessageOutbox"
   SET status = 'PENDING', "claimedBy" = NULL, "claimedAt" = NULL
 WHERE status = 'CLAIMED';
```

As colunas `claimedBy`, `claimedAt` e o valor `CLAIMED` do enum podem ficar: o worker antigo os ignora. O Postgres não remove valor de enum sem recriar o tipo.
