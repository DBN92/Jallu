# Claude como Product Manager e Tech Lead

- **Data:** 2026-12-17 · **Status:** entregue · **Projeto:** todos
- **Pedido (palavras do Daniel):** "queria que ele se comportasse como um Product Manager e TechLead,
  onde ele documenta tudo que eu pedir e em conjunto com o techlead usa as melhores práticas de
  desenvolvimento garantindo qualidade, teste de vulnerabilidade, UX e CX atuais"

## Problema
O Claude Code no servidor não tinha regras do projeto: cada sessão começava do zero, sem registro
dos pedidos e sem um portão de qualidade e segurança.

## Critérios de aceite
- [x] `CLAUDE.md` na raiz com o fluxo: entender → registrar → planejar → prévia → testes → portão → documentar → entregar.
- [x] Agentes `product-manager` e `tech-lead` em `.claude/agents/`.
- [x] Pasta `docs/produto/` com pedidos, decisões, ideias e modelos.
- [x] `scripts/qualidade.sh`: tipos, testes, build, dependências vulneráveis e segredos.
- [x] Regras para o servidor de produção (perguntar antes de reiniciar, mexer em `.env` ou dados).

## Entrega
Testado aqui: `qualidade.sh` rodado no repositório — tipos e testes ok; apontou dependências vulneráveis (ver ficha 2026-12-17-dependencias-vulneraveis). Falta: abrir o Claude Code no servidor e
conferir que ele lê o `CLAUDE.md` (comando `/memory` mostra os arquivos carregados).
