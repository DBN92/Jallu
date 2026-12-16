---
name: luna-painel
description: >-
  Como criar ou mudar telas e módulos da Luna (assistente da casa, pt-BR) no tema Painel: cartões
  e janelas no estilo pn/cr, tablet Samsung A9+, iPhone (PWA) e Fire TV. Use sempre que for criar
  uma página, um widget da tela inicial, uma janela de cadastro, um app separado na tela de início
  do iPhone, avisos no celular ou um módulo novo (API + tela + ferramenta da Luna) neste repositório.
---

# Luna · Painel

Monorepo `luna-ai/`: API Fastify 5 (`apps/api`), PWA React 19 + Vite + Tailwind 4 (`apps/web`),
tipos em `packages/shared`. Roda nativo no ZimaOS (serviço `luna-ai`), sem Docker.

## Regras da casa (vencem tudo)

1. Responder sempre em português do Brasil, em linguagem simples.
2. **Prévia antes de mudar o visual:** HTML estático no scratchpad com o CSS real do Painel,
   captura de tablet (1280x800) e iPhone (393x852). Só implementar depois do "pode seguir".
3. Não dizer que está pronto sem testar. Separar sempre "testado no simulador" de "falta testar
   no aparelho".
4. Segurança: nada de Docker; não mexer nos contêineres do Home Assistant; sem portas
   administrativas expostas; nenhuma chave no frontend (só no `.env` do servidor); nunca pedir
   senha ou token no chat; a IA só usa ferramentas de leitura; não inventar `entity_id`; a Luna
   não abre nem fecha o portão; fotos e rostos não saem do servidor; sem serviço pago no básico.
5. Sem PR sem pedido. Commit em `feat/luna-ai` com as linhas de autoria da sessão.

## Visual do Painel

Fundo azul-noite `#070b14`, texto `#e0f2fe`, destaque `#a5f3fc` (brilho `#38bdf8`),
linhas `rgba(125,211,252,.12–.25)`, aviso `#fcd34d`, atrasado `#fca5a5`. Fonte Inter.

| Peça | Classe | Medidas |
|---|---|---|
| Etiqueta | `.pn-label` / `.cr-label` | 11px, 600, caixa alta, espaçamento .13em |
| Cartão | `.pn-card` / `.cr-card` | borda 1px, raio 16–18px, padding 13–15px |
| Número grande | `.cr-met b` | 22–24px, peso 300 |
| Botão principal | `.cr-go` | fundo `#a5f3fc`, texto escuro, raio 14px |
| Janela | `Sheet` (`components/car/CarSheets.tsx`) | "MÓDULO · AÇÃO", ✕ à direita |
| Barra de progresso | `.cr-bar` (`.warn`, `.late`) | 3–5px |

- Ícones: `lucide-react`, traço 1.8. Nada de emoji como ícone de tela (só nos cartões
  que já usam: gatos, chip do celular).
- Sem círculo atrás de imagem: o carro (foto `/carro/carro.webp`) tem só o reflexo no chão (`.cr-refl`).
- Tela inicial do tablet sem rolagem: widget novo cabe na coluna (ver `.pn-left.has-car`).
- Textos curtos; o que não cabe ganha reticências, nunca quebra o layout.

## Animações do React Bits

Configurado em `apps/web/components.json` (registro `@react-bits`). Para usar um componente:

```
cd luna-ai/apps/web && npx shadcn@latest add @react-bits/<Nome>-TS-TW --dry-run   # confere antes
cd luna-ai/apps/web && npx shadcn@latest add @react-bits/<Nome>-TS-TW
```

- Sempre a variante `-TS-TW`. O arquivo vai para `src/components/bits/`; adaptar às cores do
  Painel (sem violeta, sem gradiente colorido).
- Só com pedido e prévia aprovada. Cada componente pode trazer dependências (gsap, motion,
  three): conferir o tamanho e carregar sob demanda (`lazy`) se for pesado.
- O tablet A9+ e a Fire TV são fracos: animação curta, nada rodando em loop na tela inicial,
  e respeitar `html.calm-motion` e `prefers-reduced-motion`.

## Leitura de fotos pela IA

Única foto que sai do servidor: o visor da bomba (Carro › Abastecer), lido pela Groq
(`GROQ_VISION_MODEL`, `modules/car/car.reader.ts`), sem guardar nada lá. Rostos e fotos da família
nunca saem. Leitura sempre preenche o formulário para o usuário conferir; nunca salva sozinha.

## Fundos animados

Módulo em `apps/web/src/backgrounds/`: `catalog.ts` (lista e “conforme o tempo”), `engines.ts`
(desenhos em canvas, carregado só quando ligado), `LiveBackground.tsx` (camada `.live-bg`,
primeiro filho de `.pn-home`) e `LiveBgSettings.tsx` (Ajustes › Tema). Escolha por aparelho em
`luna.liveBg` / `luna.liveBgStrength`. Fundo novo: entrada em `LIVE_BGS` + função em `BUILDERS`,
desenhando em resolução baixa e respeitando `still` (Reduzir animações). Vidro fosco nos
botões: classe `.pn-glass` na `.pn-home`, só com fundo ligado, `luna.liveBgGlass` e sem Reduzir animações.

## Luiza (filha: gestação e bebê)

Módulo `modules/luiza/` (API) e `components/luiza/` (tela). Página `/luiza` no tablet (três colunas,
`Page wide`) e app separado `/luiza/app` (manifesto `luiza.webmanifest`, ícone em `public/luiza/`).
Fase vem da data prevista (`profile.due`) até registrar o nascimento. Mamãe e papai usam cada um o seu
login; cada usuário escolhe “Mamãe” ou “Papai” uma vez e isso aparece em cada registro (`by`).
Curvas de crescimento: tabelas oficiais da OMS para meninas em `luiza.who-data.ts` (LMS por dia).
Calendário de vacinas do SUS é ponto de partida editável; a tela sempre manda conferir com a caderneta
e o médico. A Luna só anota (`luiza_log`) e consulta (`luiza_status`), nunca orienta tratamento; pode
ser desligada nos ajustes do app (`lunaAccess`). Instalar app: `CarInstallSheet`/`InstallGuide` com `app`.
Tela inicial do tablet: `LuizaHomeCard` embaixo do carro (anel + 3 linhas curtas + botões Pergunta, ou
Mamada/Fralda depois do nascimento); com carro e Luiza juntos a coluna usa `.has-two` (giratório menor).
Textos do cartão cabem em ~18 letras por linha; o resto ganha reticências. Câmera do quarto:
`room.camera` (acha sozinha pelo nome), mostrada com `CameraThumb` e `CameraViewer` montado no app.
Os apps procuram versão nova ao voltar para a tela e a cada 15 min (`onRegisteredSW` em `main.tsx`).
Avisos da Luiza (`alerts` no serviço, tela `AlertsSheet`, sino no cabeçalho): consulta na véspera
(hora) e horas antes; remédio X min antes e de novo se ninguém der; mamada depois de X horas com
silêncio de madrugada; resumo diário (vacinas, mala, primeiros dias). `check()` roda a cada minuto.

## Armadilhas do iPhone (já aconteceram)

- **Janela por baixo da barra:** janelas sempre com `createPortal(..., document.body)`.
- **Campo de data:** o do iPhone ignora a largura da coluna. Usar `DateField` (texto
  03/12/2026 com o seletor invisível por cima).
- **Campo de arquivo** aparece em inglês: usar `PhotoPick`; reduzir a foto para JPEG
  ≤ 1600px antes de enviar.
- **App separado na tela de início:** o iPhone grava nome, ícone e endereço do HTML que
  recebe. O servidor precisa entregar a página já com o manifesto dele (ver rota
  `/carro/app` em `apps/api/src/app.ts`) e a rota entra em `navigateFallbackDenylist`.
  Cada app instalado tem login e inscrição de avisos próprios.
- `font-size: 16px` em todo campo (menos que isso o iPhone dá zoom).
- `useEffect(() => el.scrollTo(...))` sem chaves: o Chrome novo devolve uma Promise e o React quebra. Sempre com chaves.

## Módulo novo (receita)

1. **API:** `apps/api/src/modules/<nome>/<nome>.service.ts` (arquivo JSON em `dataDir`,
   salvo com `mode 0o600`) + `<nome>.routes.ts` (zod, `requireAuth` em tudo). Registrar
   em `app.ts` (services, `register`, `start`/`stop`). Toda escrita devolve o status completo.
2. **Tempo real:** evento `<nome>_update` em `packages/shared/src/types` e recarregar no
   `App.tsx`.
3. **Avisos:** `push.broadcastPreferring('<App>', {...})` quando houver app separado;
   uma vez por chave, a partir das 9h no fuso do `.env`.
4. **Luna:** ferramentas em `modules/ai/tools.ts` (consultar e registrar) e uma linha na
   regra 5 de `prompt.ts`.
5. **Tela:** store zustand em `stores/`, componentes em `components/<nome>/`, página em
   `pages/`, rota preguiçosa no `App.tsx`, atalho no menu do Painel (`pn-links`), não no
   dock (já está cheio).
6. **Testes:** `apps/api/tests/<nome>.test.ts` com cálculo, serviço (pasta temporária,
   relógio falso) e rotas via `makeApp`.

## Conferir antes de entregar

```
cd luna-ai/apps/api && npx tsc --noEmit -p . && npx vitest run
cd ../web && npx tsc --noEmit -p . && npx vitest run && npx vite build
```

Depois o simulador: scripts `.cjs` no scratchpad com Playwright, respostas da API simuladas,
`serviceWorkers: 'block'`, tema `painel` no `localStorage`. Checar `scrollWidth` igual à
largura da tela, botão principal visível (`elementFromPoint`) e capturas nas duas telas.
Lembrar: o simulador é Chrome; o iPhone é Safari.

## Entrega

Resumo curto em pt-BR: o que mudou, o que foi testado, o que falta testar no aparelho e o
comando de atualização:

```
cd /DATA/AppData/luna-src/luna-ai && git pull && sudo bash scripts/update.sh --no-pull
```
