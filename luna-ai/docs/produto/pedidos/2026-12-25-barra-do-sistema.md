# Barra do sistema rolando no topo da tela inicial

- **Data:** 2026-12-25 · **Status:** implementado, falta testar no aparelho · **Projeto:** luna-ai
- **Pedido (palavras do Daniel):** "como ficaria a luna com uma barra de noticias estilo bolsa de valores
  rolando no header, com ele mostrando a memoria consumida, cpu e dados do sistema?" → escolheu
  "Preparar com servidor".

## Problema
A saúde do servidor da casa (processador, memória, temperatura, disco) não aparece na tela inicial do tema
Painel. Para saber se está quente ou cheio, é preciso perguntar à Luna.

## Para quem
Daniel, no tablet da sala (1280x800, deitado) e no iPhone (393x852).

## Proposta (prévia)
- Faixa de 46 px no topo do Painel, com os itens passando da direita para a esquerda, como cotação:
  nome, valor e variação desde a leitura anterior (▲ ▼).
- Itens: processador, memória, temperatura, disco livre (com vários discos, o mais cheio), carga e tempo ligado.
- Botão de pausar na ponta direita.
- Cor só quando importa: normal em azul-claro, atenção em amarelo, crítico em vermelho. Com alerta, o item
  fica **preso à esquerda** e não rola.

## Critérios de aceite (conferidos no simulador)
- [x] Vem **desligada**; liga em Ajustes › Tema, por aparelho.
- [x] Tela inicial do tablet continua sem rolagem em 1280x800; nada cortado em 393x852.
- [x] Mostra só dados reais de `/api/server/status`; sem leitura, mostra "—", nunca um número inventado.
- [x] Atualiza a cada 15 s, só com a barra ligada e a tela visível.
- [x] Botão de pausar com alvo ≥ 44 px, foco visível e rótulo; a escolha fica guardada no aparelho.
- [x] Com "Reduzir animações" (`html.calm-motion` ou `prefers-reduced-motion`), fica parada e desliza com o dedo.
- [x] Limites: processador ≥ 80% atenção, ≥ 95% crítico · memória ≥ 85% / ≥ 95% · temperatura ≥ 75 °C / ≥ 85 °C ·
      disco usado ≥ 85% / ≥ 95%.
- [x] O aviso vermelho "Link em tempo real perdido" continua por cima da barra.

## Fora de escopo
- Dados do MacBook (exigem um coletor no Mac e uma rota nova).
- Fire TV, tema HUD e os outros temas; telas internas.
- Avisos no celular e histórico em gráfico.

## UX / CX
- **Carregando:** nomes com "—". **Erro:** "Sem dados do servidor · última leitura às 14h31", parada.
- Leitor de tela: a cópia usada para emendar a rolagem fica escondida; valores não são anunciados a cada
  leitura. Alerta novo é anunciado uma vez.
- Números no formato brasileiro (7,2 GB). A cor nunca é o único sinal: o alerta tem ícone e texto.
- Privacidade: só com login. A barra não mostra nome do servidor, sistema nem pastas.

## Plano técnico (Tech Lead)
- **API:** nada novo. `GET /api/server/status` já existe, só leitura e com `requireAuth`.
- **Tela:** `components/SystemBar.tsx` (novo), antes das colunas em `PainelHome.tsx`;
  classes `sb-*` em `styles/themes.css`; `lib/systemBar.ts` com as contas puras (formato, limites, variação);
  ajustes `luna.sysBar` e `luna.sysBarPaused` em `stores/settings.ts` e o botão em Ajustes › Tema.
- **Animação:** só CSS `transform`, sem JavaScript por quadro e sem dependência nova.
- **Testes:** `systemBar.test.ts` (limites, formato, variação, leitura ausente) e `SystemBar.test.tsx` (pausa,
  "Reduzir animações", alerta preso, falha e descanso de tela); simulador nas duas telas:
  `scrollWidth` igual à largura, coluna esquerda sem corte, pausa e "Reduzir animações".

### Riscos
- **Animação contínua:** a skill `luna-painel` e a ficha do facelift (2026-12-23) pedem nada em loop na tela
  inicial. Esta barra é uma exceção; por isso vem desligada, pausa com a tela oculta e precisa ser medida no A9+.
- **Espaço:** a barra tira altura das colunas; conferir com carro e Luiza ligados juntos (`.has-two`).
- **Facelift:** ele também mexe no topo. Se for aprovado, a barra fica acima da saudação.
- **Processador:** o serviço calcula o uso entre duas chamadas e a referência é compartilhada; com mais de um
  aparelho ligado, o intervalo medido varia. A primeira leitura vem vazia.

## Dúvidas
- Nenhuma. A exceção à regra "nada em loop na tela inicial" foi aceita em 2026-12-25: "pode seguir e com a animaçao".

## Como medir
Depois de uma semana: a barra continua ligada no tablet, e a tela não ficou mais lenta.

## Entrega
- **O que mudou:** barra do sistema no topo do Painel e o botão em Ajustes › Tema (desligada de fábrica).
- **Testado no simulador (Chrome, API real com dados de teste):** 1280x800 sem rolagem, com carro e Luiza juntos;
  393x852 sem nada vazando; rolagem, pausa, alerta preso, "Reduzir animações", sem dados, ajuste ligando e
  desligando; rota responde 401 sem login. Com o processador 6x mais lento: 60 quadros/s com e sem a barra.
  Portão de qualidade (`--rapido`) e build da tela passaram.
- **Falta testar no aparelho:** fluidez e bateria no tablet A9+, Safari do iPhone (Dynamic Island), temperatura e
  discos reais do ZimaOS, tablet com câmeras, gatos e lava e seca ao mesmo tempo.

## Histórico
- 2026-12-25 — criado, com prévia no tablet e no iPhone.
- 2026-12-25 — aprovado com a animação; implementado.
