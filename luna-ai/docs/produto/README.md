# Produto — Luna

Onde fica registrado tudo o que o Daniel pede e o que foi decidido. Mantido pelo agente
`product-manager` (ver `CLAUDE.md` na raiz do repositório).

| Arquivo | Para quê |
|---|---|
| `PEDIDOS.md` | Lista de todos os pedidos, com status e link para a ficha |
| `pedidos/AAAA-MM-DD-assunto.md` | Ficha de cada pedido: problema, critérios de aceite, UX/CX, plano, entrega |
| `decisoes/NNNN-titulo.md` | Decisões de arquitetura (ADR): contexto, opções, escolha, consequências |
| `IDEIAS.md` | Ideias que surgiram e ainda não viraram pedido |
| `modelos/` | Modelos de ficha e de decisão |
| `../../CHANGELOG.md` | O que mudou para quem usa, em ordem de data |

Status de um pedido: `novo` → `em andamento` → `falta testar no aparelho` → `entregue`
(ou `pausado` / `cancelado`).
