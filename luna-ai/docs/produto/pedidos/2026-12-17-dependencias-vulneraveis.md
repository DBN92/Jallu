# Atualizar dependências com vulnerabilidade

- **Data:** 2026-12-17 · **Status:** novo · **Projeto:** luna-ai
- **Origem:** primeira rodada do `scripts/qualidade.sh` (npm audit, só dependências de produção).

## Problema
O npm audit apontou 3 críticas e 8 altas. A maioria vem de ferramentas de instalação/compilação
(node-gyp → request, tar, form-data; CLI do Prisma → effect, deepmerge-ts), não do código que roda
atendendo pedidos. Duas rodam no servidor em uso: `ws` (WebSocket) e `minimatch`.

## Critérios de aceite
- [ ] `ws` e `minimatch` atualizados (correção disponível, sem mudar a versão principal).
- [ ] Avaliar Prisma 7 (versão principal nova) em uma ficha própria, com teste de migração.
- [ ] Entender quem puxa `node-gyp`/`request` (provavelmente `onnxruntime-node` ou similar) e se dá para trocar.
- [ ] `qualidade.sh` sem falha de dependência, ou com exceções escritas aqui e o motivo.

## Plano técnico
`npm audit fix` só para as correções sem versão principal nova, rodar o portão completo e testar no
servidor depois do `update.sh`.
