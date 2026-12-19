# API — WebSocket (Socket.IO)

> **Legado, fora do webclient atual.** Desde a US-30b o webclient não usa Socket.IO nem o `create-order` do backend legado. O checkout gera a ficha pelo gateway (`createFicha`) e acompanha a compra por `ficha(id)` e `orderById`, com os eventos do próprio cliente pela subscription `domainEvents` do `realtime` ([ADR-013](../../../../docs/adr/ADR-013-autenticacao-e-escopo-no-realtime.md)) antecipando a consulta. O operador lê a ficha na tela `#/balcao` ([ADR-016](../../../../docs/adr/ADR-016-ficha-no-order-e-leitura-pelo-operador.md)). Este arquivo descreve o app antigo, como referência.

## Configuração

```ts
import { io } from "socket.io-client";

io(baseURL, {
  auth: { token: session.user.token }  // customer flows
});
```

**Problema no legado:** várias telas usam URL hardcoded `https://hml.api.tapapp.com.br/` independente do ambiente.

## Eventos por fluxo

### Checkout de fichas (P0)

**Tela:** `(old)/checkout/page.tsx`

| Evento | Direção | Payload | Ação |
|--------|---------|---------|------|
| `connect` | — | — | Emite `check_payment_token` |
| `check_payment_token` | Client → Server | `paymentTokenId` | Solicita status |
| `update_payment_token` | Server → Client | `"processing"` \| `"paid"` | Toast loading/sucesso |
| `disconnect` | — | — | Indicador offline |

### Checkout store (P2)

**Tela:** `store/checkout/page.tsx`

| Evento | Direção | Payload |
|--------|---------|---------|
| `check_payment_token` | Client → Server | `orderId` |
| `update_order` | Server → Client | status pagamento |

### Fila do montador (P3)

**Telas:** `mounter/page.tsx`, `(test)/queue/page.tsx`

| Evento | Direção | Payload |
|--------|---------|---------|
| `new_token_party_{partyId}` | Server → Client | `IPaymentToken` |
| `update_token_party_{partyId}` | Server → Client | `IPaymentToken` atualizado |

**Nota:** `partyId` hardcoded como `1` no mounter.

## Status de pagamento (fichas)

| Status socket | UI |
|---------------|-----|
| `processing` | Toast "Processando pagamento..." |
| `paid` | Toast "Pagamento autorizado!" |

## Recomendações para novo repo

1. `NEXT_PUBLIC_SOCKET_URL` ou derivar de `NEXT_PUBLIC_API_URL`
2. Hook reutilizável `usePaymentSocket(paymentTokenId)`
3. Reconexão automática e feedback offline
4. Tipar payloads dos eventos
