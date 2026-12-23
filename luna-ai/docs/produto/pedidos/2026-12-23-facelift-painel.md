# Facelift da tela inicial do tablet (Painel)

- **Data:** 2026-12-23 · **Status:** prévia enviada, esperando "pode seguir" · **Projeto:** luna-ai
- **Pedido (palavras do Daniel):** "Me de uma sugestão de facelift" → escolheu "Luna no tablet".

## Problema
A tela inicial funciona, mas tem espaços vazios (coluna da direita só com relógio e dois números; meio da
coluna esquerda vazio), aparelhos ligados se destacam pouco e as cenas rápidas ficam escondidas.

## Para quem
Tablet Samsung A9+ na sala (1280x800, deitado); o iPhone herda a mesma organização em uma coluna.

## Proposta (prévia)
- Topo: saudação ("Boa noite, Daniel" + resumo da casa) e chips de clima, quem está em casa e luzes acesas.
- Esquerda: **cenas** (Boa noite, Filme, Sair, Acender), botão giratório menor e barra "Fale com a Luna"
  com a Aurora.
- Centro: filtro por cômodo e grade 4 colunas; ligado fica aceso (âmbar para luz, azul para TV), com
  interruptor e barra de brilho.
- Direita: relógio, clima com as próximas horas, carro, recados e lava e seca em cartões curtos.

## Critérios de aceite (se aprovado)
- [ ] Tela inicial do tablet sem rolagem; tudo cabe em 1280x800.
- [ ] Alvos de toque ≥ 44 px; textos que não cabem ganham reticências.
- [ ] Cenas usam as que já existem (`/api/tv/scene/*`); nada de portão nem tranca.
- [ ] Filtro por cômodo usa as áreas do Home Assistant (sem inventar `entity_id`).
- [ ] Desempenho: sem animação contínua na tela inicial; respeita "Reduzir animações".

## Fora de escopo
- Outros temas (Céu, Moderno) e as telas internas (Carro, Luiza, Câmeras).

## Plano técnico (Tech Lead)
Mexer em `components/PainelHome.tsx` e nas classes `pn-*` de `styles/themes.css`, por partes (topo,
cenas, grade, coluna direita), cada parte com prévia no simulador. Testes do que tiver lógica (resumo da
casa, filtro por cômodo).

## Como medir
Daniel usa uma semana e diz se acha as coisas mais rápido e se a tela ficou mais bonita.

## Entrega
