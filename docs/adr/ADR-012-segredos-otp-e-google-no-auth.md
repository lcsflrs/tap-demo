# ADR-012 — Segredos obrigatórios, OTP por e-mail e Google com audience no `auth`

**Status:** Aceito

## Contexto

O `auth` (ADR-007) e o `api-gateway` subiam com segredos de exemplo publicados no repositório (`dev-auth-jwt-secret-change-me`, `dev-otp-pepper-change-me`). Fora de `production` o código OTP era sempre `123456`, e o código ia para o log. O e-mail nunca era enviado. O login Google aceitava qualquer access token válido, de qualquer app, e não exigia e-mail verificado. A verificação do OTP não era atômica, e o pedido de código só tinha um cooldown de 30 s (US-23).

## Decisão

1. **`NODE_ENV` é o guarda-corpo dos valores de dev.**
   - `AUTH_JWT_SECRET` (auth e gateway) e `AUTH_OTP_PEPPER` (auth) são lidos uma vez, no construtor do serviço. Se faltarem ou forem o valor de exemplo, o default de dev só vale com `NODE_ENV` igual a `development` ou `test`, e com aviso no log.
   - Em qualquer outro valor, inclusive ausente ou `staging`, o bootstrap falha e a mensagem nomeia a variável. Fora de dev, o segredo também precisa de pelo menos 32 caracteres.
   - O `scripts/dev-all.ts` define `NODE_ENV=development` quando ele está ausente. O `NODE_ENV ?? 'development'` do kernel continua, porque ali é só um rótulo do envelope e não decide nada de segurança.
2. **OTP fixo só com flag.** `AUTH_OTP_FIXED_CODE` (6 dígitos) só vale em `development`/`test`; definido em outro `NODE_ENV`, o boot falha. Sem a flag, o código é aleatório também em dev, e o serviço não loga mais o código.
3. **Envio por SMTP.**
   - Porta `EmailSender` com dois adapters:
     - `SmtpEmailSender`, sobre a biblioteca `nodemailer` (dependência nova). A escolha vem da portabilidade: SMTP funciona com qualquer provedor (SES, SendGrid, Mailgun) e com Mailpit local, sem prender o serviço a um SDK.
     - `LogEmailSender`, que loga o código. Só existe em `development`/`test`.
   - Fora de dev, o boot exige:
     - `AUTH_EMAIL_TRANSPORT=smtp`;
     - `AUTH_SMTP_URL`, que precisa ser `smtps://` ou leva `requireTLS`, e nunca vai para o log;
     - `AUTH_EMAIL_FROM`.
   - Envio:
     - Cada envio faz 2 tentativas, com timeout de inatividade de 2,5 s por fase e prazo total de 8 s (abaixo dos 10 s do gateway, que mapeia o próprio timeout para 504).
     - Se falhar, o código recém-gravado é consumido e a resposta é 503. Não há sucesso silencioso. Consumido, ele não vale nem trava o cooldown, mas continua contando nos limites por e-mail e IP: apagar abriria repetição sem limite contra endereços que o provedor recusa.
     - O e-mail não ecoa o `fullName`, que ainda não foi verificado e sairia do remetente oficial. O `fullName` é recusado com mais de 80 caracteres ou com caracteres de controle ou bidi.
     - Depois da entrega, só os códigos anteriores ao entregue são invalidados; um pedido gravado durante o envio continua valendo.
     - Códigos anteriores só são invalidados depois de um envio bem-sucedido.
4. **Transações.**
   - O pedido de código grava numa transação que começa com `pg_advisory_xact_lock` por e-mail e por IP. O lock serializa o cooldown, os limites e o insert. O e-mail sai depois do commit.
   - A verificação roda fora de transação: cada `updateMany` é atômico, com `attempts < max` para reservar a tentativa e `consumedAt IS NULL` para consumir. Assim a tentativa errada persiste mesmo quando a resposta é 400. A forma está generalizada na regra 1 do `repos/order/docs/04`.
5. **Limites do pedido de código.** São contados nas próprias linhas de `EmailOtp` e funcionam em dois degraus:
   - por e-mail: 5 em 15 min e 20 em 24 h;
   - por IP: 30 em 15 min e 200 em 24 h.

   Sobre o IP e a retenção:
   - O gateway repassa o IP em `RequestEmailOtpRequest.client_ip`.
   - Fora de dev, o gateway exige `TRUST_PROXY` explícito (`false`, número de hops ou lista de CIDR); `true` é recusado por ser forjável.
   - Número de hops só é seguro se a porta do gateway não for alcançável sem passar pelo proxy: quem chega direto escolhe o `X-Forwarded-For` e o teto por IP cai (o teto por e-mail continua). Nesse caso, use a lista de CIDR dos proxies.
   - O `auth` guarda só o hash do IP, normalizado: IPv6 vira o prefixo /64.
   - A porta gRPC do `auth` é rede interna, porque `client_ip` é informado pelo chamador.
   - A janela de 24 h cabe na retenção da US-27, que apaga em `expiresAt` + `RETENTION_EMAIL_OTP_DAYS` (≥ 1).
6. **Google.** O webclient continua mandando o access token.
   - O `auth` consulta o `tokeninfo` (POST) e exige `aud === GOOGLE_CLIENT_ID` (`azp` só quando não há `aud`), `email_verified` e o mesmo `sub` e `email` no `userinfo`.
   - Timeout de 4 s por chamada. Token inválido dá 400; Google fora, ou `GOOGLE_CLIENT_ID` ausente, dá 503.

## Alternativas consideradas

| Alternativa | Por que foi descartada |
|-------------|------------------------|
| Flag extra `AUTH_ALLOW_DEV_SECRETS` | Mais uma variável para esquecer; `NODE_ENV` já separa dev de não-dev |
| SDK de um provedor de e-mail, ou `fetch` cru para a API dele | Prende o serviço a um fornecedor; SMTP cobre todos e roda local |
| Fila ou outbox para o e-mail | O `auth` não tem broker (ADR-007); o usuário espera o código agora e precisa saber da falha |
| Tabela de rate limit ou Redis | Infra nova; as linhas de `EmailOtp` já contam os pedidos |
| ID token do Google com verificação JWKS | Muda o fluxo do webclient e pede uma biblioteca de JWT |
| JWT com `jose` e RS256/EdDSA, chave pública no gateway | Avaliado e **adiado** para uma US própria: exige rotação, `kid` e convivência com tokens HS256 ativos. Até lá, HS256 com segredo obrigatório e o gateway exigindo `alg` HS256 |

## Consequências

- **Breaking para deploys:** ambiente não-dev sem os segredos, o SMTP e o `TRUST_PROXY` não sobe. Em dev, é preciso `NODE_ENV=development`, e `AUTH_OTP_FIXED_CODE=123456` para manter o código fixo.
- **Limites exatos sob concorrência:** o advisory lock serializa por e-mail e por IP, então pedidos paralelos do mesmo IP para e-mails diferentes também respeitam o teto por IP.
- **Fora de escopo:** quem troca o e-mail na conta Google e já tem `googleSub` gravado colide no `@unique` (erro interno).
- **Teste de integração local:** o teste de concorrência roda contra Postgres (`OUTBOX_IT_DATABASE_URL`, o mesmo gate dos outros testes de integração), como gate local.
