# Animação da voz da Luna mais moderna

- **Data:** 2026-12-17 · **Status:** falta testar no aparelho · **Projeto:** luna-ai
- **Pedido (palavras do Daniel):** "a animação da voz da Luna que não gostei, me de mais sugestões, tipo modernas, hoje está só um círculo"

## Problema
No tema Painel, a conversa por voz em tela cheia mostra só um círculo que pulsa num ritmo fixo
(`.sky-orb`), sem acompanhar a voz de verdade. Parece parado e antigo.

## Para quem
Tablet A9+ (principal, "Oi, Luna"), iPhone (PWA) e Fire TV, tema Painel.

## Critérios de aceite
- [x] Animação acompanha o volume real (microfone ao ouvir, voz da Luna ao falar).
- [x] Três estados distintos: ouvindo, pensando, falando.
- [x] Cores do Painel (azul-claro e branco), sem violeta nem gradiente colorido.
- [x] Leve no tablet: canvas em resolução baixa, nada rodando fora da conversa.
- [x] "Reduzir animações": imagem parada, sem movimento.

## Fora de escopo
- Temas que já usam o globo de partículas (`LunaOrb`).

## UX / CX
Mesma tela de hoje (`VoiceFocus`): animação à esquerda no tablet e em cima no iPhone, texto ouvido e
resposta ao lado, botão ✕ de 44 px. Sem mudança nos textos.

## Plano técnico (Tech Lead)
Após a escolha: componente novo em `components/VoiceWave.tsx` (canvas, `requestAnimationFrame` só com a
tela aberta, nível vindo do `levelRef` que já existe), trocando o `.sky-orb` em `VoiceFocus.tsx`.
Função pura do desenho testada (formas por estado e nível); prévia de novo no simulador antes de entregar.

## Prévia (2026-12-17)
Cinco opções, interativas, com troca de estado: A Aurora (bolha de luz), B Ondas (linhas), C Barras
(quatro pílulas), D Anel (traços em volta), E Borda de luz (a borda da tela brilha).
Capturas tablet 1280x800 e iPhone 393x852 sem rolagem lateral.

## Como medir
Daniel aprova a opção na prévia e, depois de uma semana, diz se gosta de ver a Luna falando.

## Entrega
- Escolha do Daniel: **A · Aurora** ("Quero a aurora").
- Feito: `lib/aurora.ts` (desenho e volume, funções puras), `components/VoiceAurora.tsx` (canvas) no lugar do
  `.sky-orb` em `VoiceFocus.tsx` (temas Painel e Céu). Na voz básica, sem volume real, a bolha "fala" com
  sílabas de mentira para não ficar parada.
- Testado no simulador: 6 testes novos (cresce com a voz, pensando gira mais rápido, volume real × de
  mentira, suavização); conversa simulada no app com a Aurora no tablet 1280x800 e iPhone 393x852, sem
  rolagem lateral.
- Falta testar no aparelho: fluidez no tablet A9+ e na Fire TV.

