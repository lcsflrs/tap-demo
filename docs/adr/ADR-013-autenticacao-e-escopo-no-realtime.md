# ADR-013 — Autenticação e escopo de dados no `realtime`

**Status:** Aceito

## Contexto

O `realtime` liga uma fila com binding `#` e entrega cada evento do sistema a qualquer conexão WebSocket, sem verificar identidade. O `payloadJson` sai completo: itens, valores, ids de cliente e motivos de falha de pagamento. O CORS só vale para HTTP. O monitor do webclient depende desse "ver tudo" (US-24).

## Decisão

1. **JWT no handshake.**
   - O `onConnect` do `graphql-ws` exige `connectionParams.authorization` (`Bearer <jwt>`) ou, na falta dele, `connectionParams.token`.
   - O token é o do `auth` (HS256, `iss=tap-auth`, `exp`, `sub` = `customerId`), com a política de segredo do ADR-012: valor de dev só em `development`/`test`; fora disso, ausente, de exemplo ou curto derruba o boot.
   - Token ausente ou inválido fecha a conexão com 4403. A conexão também fecha com 4403 quando o `exp` vence com ela aberta.
   - O verificador é duplicado no `realtime`, como no gateway. Mover para o `@tap/kernel` não serviria ao gateway (ADR-006), e JWT não é scaffolding EDA.
   - `servicesHealth` por HTTP também exige o Bearer. Só a query `health` segue pública, porque é o alvo do poll entre serviços.
2. **Dois modos em `domainEvents(scope)`.**
   - `MINE` (padrão): o servidor entrega só os eventos cujo dono é o `customerId` do token. Os filtros opcionais (`correlationId`, `eventTypes`, `producers`) só estreitam esse conjunto.
   - `ALL` (monitor): stream completa, só com `REALTIME_MONITOR_ENABLED`. A flag é ligada por padrão em `development`/`test` e desligada fora; `true`/`false` explícitos sobrepõem. Desligada, a subscription responde com o código `MONITOR_DISABLED`. O JWT não tinha papéis, por isso a flag é o único controle. O claim `operator` do [ADR-016](./ADR-016-ficha-no-order-e-leitura-pelo-operador.md) só autoriza a leitura da ficha e não abre o monitor.
   - Como o cadastro por OTP é aberto, a flag ligada fora de dev equivale a stream pública, com payload completo, para qualquer pessoa que crie conta. Não ligue em ambiente exposto; o mesmo vale para `NODE_ENV=development` copiado do `.env.example`, que liga o monitor e aceita o segredo de exemplo.
3. **Dono do evento por índice em memória.**
   - Dono = `payload.customerId`, quando existe; senão, o dono registrado para `payload.orderId`.
   - O índice `orderId → customerId` é alimentado por todo evento que traz os dois campos: `order.created` e os comandos `order.*-requested` da saga. É um LRU com teto `REALTIME_OWNER_INDEX_MAX`, e a resolução é síncrona no handler do consumer.
   - Evento sem dono resolvido não vai a nenhum cliente `MINE` (fail-closed); só o monitor o vê. Eventos do `partner` não têm dono de cliente.
   - Rejeitado: `customerId` no `metadata` do envelope. Exigiria mudar os publishers de `order`, `payment` e `inventory` e propagar o campo em cada consumer, e eventos já na fila ficariam sem ele.
4. **Allowlist do payload no modo `MINE`.**
   - Passam: `orderId`, `status`, `totalInCents`, `installments`, os carimbos de tempo (`createdAt`, `completedAt`, `failedAt`, `approvedAt`, `reservedAt`, `confirmedAt`, `releasedAt`, `timedOutAt`), `failurePhase`, `sagaStep` e `items` reduzido a `{ name, quantity }`.
   - Qualquer outra chave sai, inclusive chaves novas. `metadataJson` vai nulo.
   - A redação é calculada uma vez por evento, na ingestão.
5. **Limites.** No máximo `REALTIME_MAX_SUBSCRIPTIONS_PER_CONNECTION` (10) subscriptions por conexão e `REALTIME_MAX_SUBSCRIPTIONS_PER_USER` (30) por usuário. Passar do limite responde `TOO_MANY_SUBSCRIPTIONS` sem abrir a subscription.

## Consequências

- **Breaking:** conexão sem JWT é recusada, inclusive para o health. Sem `scope: ALL`, o cliente só vê os próprios eventos. O monitor do webclient passa a exigir login e usa `scope: ALL`.
- **O índice se perde em restart**, e numa reconexão do broker perdem-se as mensagens publicadas durante a queda (a fila é exclusiva e autoDelete), inclusive o `order.created`. Nos dois casos, fatos de pedidos em voo ficam sem dono até o próximo comando da saga, e os eventos terminais podem não chegar. Quem precisa do estado consulta o `eventTimeline` autenticado (US-21).
- **O `realtime` passa a conhecer dois campos de payload** (`customerId`, `orderId`) e a forma da allowlist. Se o `order` renomear esses campos, o modo cliente fica vazio (fail-closed); os specs usam fixtures com a forma real dos payloads.
- **Três cópias da verificação de JWT** (auth assina; gateway e realtime verificam). Uma troca de algoritmo (RS256/`kid`, adiada no ADR-012) precisa ser feita nas três.
- **Vaga de subscription presa:** uma subscription recusada na validação depois do `onSubscribe` só devolve a vaga no fechamento da conexão.
