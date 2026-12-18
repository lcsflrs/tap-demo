# US-30b — Checkout pela saga, com o QR lido no balcão

**Tier:** 5 (produto)
**Tipo:** Integração
**Parte de:** US-30 ([ADR-015](../adr/ADR-015-compra-do-webclient-pelo-eda.md))
**Depende de:** US-30a, US-24 (realtime autenticado)

---

## História

> Como **cliente da loja**,
> quero **gerar a ficha no checkout e ter a compra feita quando o QR for lido no balcão**,
> para que **eu só pague pelo que ainda há em estoque quando retiro o pedido**.

---

## Decidido (ADR-015)

- O QR continua no balcão. A ficha só vira pedido depois da leitura.
- Na leitura, a saga reserva o estoque, validando o saldo daquele momento, e em seguida cobra.
- A UI mantém a escolha saldo × cartão, que a saga ainda não usa (US-32).

## Escopo

### Dentro

1. Ficha no EDA: o checkout cria a ficha com os itens e uma `idempotencyKey` (UUID por tentativa, reaproveitada em retries e duplo clique). O QR codifica a ficha.
2. Leitura no balcão: um comando transforma a ficha em pedido (`order.created`) e começa a saga. Ler a mesma ficha duas vezes devolve o mesmo pedido.
3. O cliente acompanha a saga pela subscription `domainEvents` (US-24), com polling no `orderById` como fallback, e vê os estados: ficha aguardando leitura, `PROCESSING`, `COMPLETED` e `FAILED` com `failurePhase` e motivo.
4. Saem o `create-order` legado, o `socket.io-client` e o `purchaseHistory` no `localStorage`.
5. Infraestrutura de teste do webclient (`bun test`) e testes do hook de criação e do mapeamento de estados.

### A decidir no início

- Quem lê o QR (operador do Bar no `partner`, ADR-009?) e com qual permissão.
- Onde a ficha vive (`order`, ADR-009 põe Ficha/Order no `order`) e quanto tempo vale.

---

## Critérios de aceite

1. A leitura da ficha gera `order.created` e a saga avança; o monitor mostra a sequência para esse `correlationId`.
2. Duplo clique em gerar a ficha, ou leitura repetida, devolve a mesma ficha e o mesmo pedido.
3. Sem estoque no momento da leitura, o cliente vê a falha de estoque. Falha de pagamento mostra a mensagem correta e o estoque aparece liberado.
4. Há testes do hook de criação e do mapeamento de estados da saga.
