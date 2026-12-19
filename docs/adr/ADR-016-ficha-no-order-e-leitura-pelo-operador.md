# ADR-016 — Ficha no `order` e leitura pelo operador

**Status:** Aceito

## Contexto

O [ADR-015](./ADR-015-compra-do-webclient-pelo-eda.md) decidiu que o QR continua no balcão e que a ficha só vira pedido depois da leitura (US-30b). Faltava dizer onde a ficha vive, quem pode lê-la e o que a leitura faz.

O roster de operadores do Bar pertence ao `partner` ([ADR-009](./ADR-009-partner-operation-bar.md)), mas ele ainda não tem transporte nem os gates P-04 (identidade do Worker) e P-05 (claim do Partner). O `auth` não emite papéis: o JWT só identifica o cliente.

## Decisão

1. **A ficha é um agregado do `order`** (`Ficha`), separado do `Order` e sem eventos de domínio: nenhum consumidor precisa da criação.
   - Congela itens, nome e preço lidos do catálogo do `inventory` no momento do checkout (ADR-011). A leitura cobra esse valor, mesmo que a oferta mude depois.
   - Vale 24 h (`FICHA_TTL_HOURS`). Depois disso a leitura é recusada (`FICHA_EXPIRED`).
   - Tem um `code` de 8 caracteres (Crockford base32), único, que o QR codifica e o operador pode digitar. Na entrada, `O` vale `0` e `I`/`L` valem `1`.
   - `CreateFicha` exige `idempotencyKey`. Repetir a chave com o mesmo carrinho devolve a mesma ficha, no estado em que estiver (inclusive expirada): uma nova tentativa de checkout usa chave nova. Mesma chave com outro carrinho é recusada.
2. **A leitura (`RedeemFicha`) cria o pedido.** Na mesma transação: o `Order` é gravado com as linhas congeladas, a ficha é marcada como lida (condicional a `redeemedAt IS NULL`) e o `order.created` de sempre vai para a outbox. A saga segue igual: a reserva valida o estoque daquele momento e depois vem a cobrança.
   - Ler de novo devolve o mesmo pedido. Duas leituras simultâneas geram um só pedido: a perdedora desfaz a transação e devolve o vencedor.
   - O `Order` leva `idempotencyKey = ficha:<fichaId>`, uma segunda trava no banco contra pedido duplicado. O `:` fica fora do padrão aceito na chave do `createOrder`, então o cliente não consegue ocupar essa chave antes da leitura.
   - O pedido pertence ao cliente da ficha, então o `realtime` entrega os eventos a ele (ADR-013).
   - A resposta da leitura traz os itens congelados (o que entregar) e o estado atual do pedido. O operador acompanha o pedido pela consulta só de leitura `GetCounterFicha(code, shop_id)`, que devolve a mesma resposta sem criar nada: entrega quando o estado for `COMPLETED`, não entrega quando for `FAILED`. Ficha ainda não lida responde `FICHA_NOT_REDEEMED`. O operador não recebe os eventos do `realtime`, que continuam só do dono.
3. **Permissão interina de operador.** O `auth` lê `OPERATOR_EMAILS` (lista separada por vírgula). Quem entra com um e-mail da lista recebe `operator: true` no JWT, e o resultado do login informa isso. O gateway só aceita `redeemFicha` e `counterFicha` com `operator === true`.
   - O token de operador expira em `OPERATOR_JWT_TTL_SECONDS` (padrão 12 h, um turno), não nos 7 dias do cliente. Vale o menor entre esse valor e `AUTH_JWT_TTL_SECONDS`.
   - Quando o `partner` tiver o roster com P-04/P-05, o claim passa a vir da query de autorização do Bar (ADR-009, item 17), e a lista sai.
4. **A loja do balcão.** A leitura recebe o `shopId` do balcão e recusa ficha de outra loja (`FICHA_WRONG_SHOP`). É uma guarda contra erro de balcão, não controle de acesso: o operador ainda não tem loja vinculada.

## Consequências

- **Risco aceito até o roster do `partner`:** qualquer operador da lista lê fichas de qualquer loja e dispara a cobrança.
- Tirar um e-mail da lista não revoga tokens já emitidos: valem até expirar (no máximo `OPERATOR_JWT_TTL_SECONDS`, 12 h no padrão). Revogação imediata exige rotacionar `AUTH_JWT_SECRET`, o que derruba todas as sessões.
- O gateway expõe `createFicha` e `ficha(id)` ao cliente logado e `redeemFicha` e `counterFicha` ao operador. Erros de ficha chegam com `extensions.code` estável: `FICHA_NOT_FOUND`, `FICHA_EXPIRED`, `FICHA_WRONG_SHOP`, `FICHA_NOT_REDEEMED`.
- Fichas expiradas ficam no banco, sem limpeza e sem teto por cliente. Limpeza e limite de taxa (US-19) ficam para depois.
- O monitor do `realtime` continua controlado só pela flag `REALTIME_MONITOR_ENABLED`.
- Rejeitado: criar o `Order` no checkout num estado "aguardando leitura". O pedido nasceria sem reserva, a saga e o watchdog teriam um estado novo, e o dev decidiu que a ficha só vira pedido na leitura.
- Rejeitado: entregar ao operador os eventos do `realtime` pelo `correlationId` que ele leu. Exigiria um terceiro modo de assinatura no ADR-013; a consulta pelo código basta para o balcão.
- Rejeitado: esperar o roster do `partner` para ter a leitura. São vários passos do ADR-009 ainda pendentes.
