# ADR-019 — Uma worktree e um Planner por feature no Orca

**Status:** Aceito — decidido em 2026-12-25. Vale para o desenvolvimento local, não para a arquitetura do produto.

## Contexto

A skill `dev-workflow` concentrava requisitos, implementação e coordenação numa única sessão, com revisores chamados ao final. Ela não isolava features simultâneas nem previa como resolver uma discordância técnica entre quem implementa e quem revisa. O LoadWise já usa um fluxo no Orca com papéis separados, e manter dois fluxos no tap deixaria dúvida sobre qual deles vale.

## Decisão

1. **`bun run feature` é a entrada para features.** No checkout principal, o launcher pede título e descrição, ou os recebe como argumentos: `bun run feature retry-no-consumo "US-25: publicação durável"`. Cada pedido abre uma worktree a partir de `origin/develop`, na branch `codex/<nome>`.
2. **Quatro papéis, com modelos fixados [no launcher](../../scripts/orca/feature.mjs):**
   - [Planner](../../scripts/orca/planner.md) (GPT Astra): levanta requisitos, tira dúvidas com o usuário e coordena. Não edita o produto.
   - [Implementer](../../.claude/agents/implementer.md) (Claude Sonnet): único que edita código, testes e documentação.
   - [Reviewer](../../.claude/agents/reviewer.md) (Claude Opus): confere em leitura o diff completo contra os requisitos.
   - [Council](../../scripts/orca/council.md) (GPT Astra e Claude Fable): só em discordância técnica. Exige consenso explícito. Sem ele, a decisão volta ao usuário.
3. **Requisitos completos liberam a implementação sem novo aval.** Só o usuário autoriza uma suposição.
4. **O fluxo termina antes do commit.** Commit, push, PR e merge ficam com o usuário.
5. **Só uma feature por vez usa o ambiente local.** As worktrees isolam arquivos, mas Postgres, RabbitMQ e portas são os mesmos.
6. **`dev-workflow` e `final-reviewer` foram removidos.** As verificações do `final-reviewer` passaram para o Reviewer.

## Alternativas consideradas

- **Manter os dois fluxos**, com a `dev-workflow` para tarefas pequenas. Rejeitada pelo usuário em favor de um fluxo só.
- **Acrescentar apenas o Council à `dev-workflow`.** Rejeitada: não separa o planejamento da implementação nem isola features.
- **Isolar também banco, broker e portas por worktree.** Adiada: exige parametrizar o compose e as portas de todos os serviços.

## Consequências

- Cada feature abre pelo menos três sessões de agente, mais duas se o Council entrar: consome mais cota do que a `dev-workflow`.
- Os textos dos papéis e os modelos vêm do checkout onde o launcher foi aberto. Mantenha-o disponível durante a feature.
- A worktree recebe `origin/develop`: alterações locais ainda não integradas não vão junto.
- Mudanças simultâneas em `.proto`, payloads de evento, `@tap/kernel` e migrations podem se contradizer mesmo quando o Git as mescla. O Planner confere as worktrees ativas, e a ordem de integração precisa ser verificada antes do merge.
- Se um modelo sair do catálogo, `bun run feature:check` falha sem escolher substituto.
