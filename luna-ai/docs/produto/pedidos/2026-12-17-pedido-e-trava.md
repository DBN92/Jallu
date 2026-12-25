# Comando /pedido e trava automática no fim da resposta

- **Data:** 2026-12-17 · **Status:** falta testar no servidor · **Projeto:** luna-ai
- **Pedido (palavras do Daniel):** "Sim, faça as duas" (o comando `/pedido` e a trava automática).

## Problema
O `CLAUDE.md` descreve o fluxo, mas nada garante que ele é seguido: o Claude pode mexer no código e
entregar sem ficha, sem histórico ou com teste quebrado.

## Critérios de aceite
- [x] `/pedido <texto>` roda o fluxo inteiro com os agentes `product-manager` e `tech-lead`.
- [x] Ao terminar uma resposta, se o código da Luna (`apps/`, `packages/`, `scripts/`) mudou na sessão
      e falta a ficha em `docs/produto/pedidos/` ou o `CHANGELOG.md`, o Claude é obrigado a voltar.
- [x] Mesmo caso, se `qualidade.sh --rapido` falhar, o Claude é obrigado a voltar e corrigir.
- [x] Sem mudança de código, a trava não faz nada (resposta normal, sem atraso).
- [x] O portão não roda de novo se o código não mudou desde a última vez que passou.
- [x] Não prende em laço: depois de 3 tentativas, avisa o Daniel e deixa sair.

## Fora de escopo
- Projetos em `Jaque/` (só a Luna tem portão de qualidade).
- Dependências vulneráveis que já existem só avisam na trava (têm ficha própria) e não bloqueiam.

## Plano técnico
- `luna-ai/scripts/trava-claude.sh`: modo `inicio` (SessionStart) guarda o commit do início da sessão em
  `.git/claude-trava/`; modo normal (Stop) compara esse commit com o código atual, inclusive arquivos novos.
- `.claude/settings.json` liga os dois hooks. `.claude/commands/pedido.md` cria o `/pedido`.
- `qualidade.sh` ganhou `--audit-aviso` (vulnerabilidade só avisa).
- Riscos: atraso de ~1–2 min na resposta que mexe em código (só quando o código mudou). O script só lê
  e roda testes; não instala, não reinicia serviço, não toca em dados nem `.env`.

## Como medir
Toda mudança de código da Luna no `git log` vem com ficha e linha no `CHANGELOG.md`.

## Entrega
Testado aqui: trava bloqueia sem ficha/histórico, passa com eles e portão ok, não age em sessão sem
mudança de código. Falta testar no servidor: `git pull` em `/DATA/AppData/luna-src`, abrir o Claude Code
de novo (ou `/hooks` uma vez) e conferir que `/pedido` aparece.
