# Conversa por voz melhor com a Luna

- **Data:** 2026-12-17 · **Status:** teste do Gemini Live pronto, falta testar no aparelho · **Projeto:** luna-ai
- **Pedido (palavras do Daniel):** "Eu queria uma melhor comunicação com áudio". O que incomoda:
  "Tudo" — ela não entende direito, a voz soa robótica, demora para responder e o "Oi, Luna" falha.
- Pergunta anterior: usar o FreeLLMAPI para não pagar tokens.

## Como funciona hoje (tablet)
1. **Chamado** "Oi, Luna": Vosk no tablet, sem internet (teste com vozes sintéticas: ~80% de acerto).
2. **Pedido**: Vosk no tablet ou reconhecimento do Android (Google), com transcrição no servidor (Groq Whisper).
3. **Resposta**: Ollama local (qwen2.5:3b) ou Groq na nuvem, conforme o modo e a pergunta.
4. **Fala**: Piper no servidor (voz "Dii"), ou a voz do Android se o Piper falhar.
5. Alternativa: voz em tempo real da OpenAI (paga).

## Decisão sobre o FreeLLMAPI
Não usar. A Luna já usa a Groq grátis e o Ollama local; o FreeLLMAPI só troca o "cérebro" (texto), não
resolve reconhecimento, voz nem chamado; espalha as conversas da casa por dezenas de empresas (LGPD) e o
próprio projeto diz que não é para uso em produção.

## Critérios de aceite (a confirmar depois do diagnóstico)
- [ ] "Oi, Luna" aceito em ≥ 9 de 10 chamados normais, e no máximo 1 engano por dia com a TV ligada.
- [ ] O que foi dito aparece certo em ≥ 9 de 10 pedidos comuns da casa.
- [ ] A voz começa em até ~2 s depois que o Daniel para de falar (hoje: medir).
- [ ] Voz natural em pt-BR, sem custo por uso.
- [ ] Nenhum áudio vai para fora além do que já vai hoje (transcrição na Groq), sem avisar o Daniel.

## Fora de escopo
Docker, serviço pago no básico, escuta no iPhone em segundo plano (o iOS não permite).

## Plano
1. **Medir** (feito): `sudo bash scripts/diagnostico-voz.sh` mostra chamados aceitos/recusados, pedidos sem
   resposta, tempo até a resposta e até a voz, e quais peças estão configuradas.
2. Com os números, atacar na ordem do maior incômodo: chamado, entendimento, demora, voz. Cada etapa com
   prévia/ficha própria se mudar tela, e teste antes/depois com o mesmo diagnóstico.

## Etapa 1: teste do Gemini Live (pedido em 2026-12-17: "Sim, prepara o teste do Gemini Live")
Decisão do Daniel: testar a conversa direta por áudio do Google (grátis), sabendo que no plano grátis o
Google recebe o áudio e pode usar para melhorar os produtos dele.

**Critérios do teste**
- [x] Liga só com `GEMINI_API_KEY` no `.env`; sem a chave, tudo continua como hoje (OpenAI ou voz básica).
- [x] A chave nunca sai do servidor: o tablet recebe um token temporário de uso único, com a configuração
      travada pelo servidor (modelo, instruções e ferramentas).
- [x] Mesmas ferramentas da voz em tempo real atual, executadas e validadas pelo servidor
      (`/api/voice/tools`); portão continua fora.
- [x] Fala em português do Brasil, com transcrição salva no histórico como hoje.
- [x] No tablet: "Oi, Luna" → conversa com o Gemini → volta ao chamado 8 s depois da resposta se ninguém continuar.

**Plano técnico**
- API: `integrations/gemini/live.client.ts` cria o token temporário (REST `auth_tokens`); `voice.routes.ts`
  escolhe o provedor (`VOICE_REALTIME_PROVIDER`: auto/openai/gemini) e converte as ferramentas.
- Tela: `lib/geminiLive.ts` (WebSocket, microfone em PCM 16 kHz, saída 24 kHz) usado pelo mesmo
  `useRealtimeVoice` — sem mudança visual (a lista de vozes em Configurações mostra as do Gemini).
- Riscos: privacidade (aviso acima); modelos em prévia mudam de nome (`GEMINI_LIVE_MODEL` no `.env`);
  no navegador, o modo "só responde quando chamada pelo nome" não existe no Gemini (no tablet o chamado é
  do próprio app, então não afeta o teste).
- Testes: conversão de áudio e de ferramentas (funções puras), token e rota com `fetch` simulado.

**Entrega da etapa 1 (2026-12-17)**
- Feito: token temporário no servidor (uso único, vale 1 min para abrir e 30 min de conversa); conexão do
  navegador direto com o Google; microfone desligado enquanto a Luna fala (evita ela ouvir a própria voz);
  ferramentas pela mesma rota validada; histórico salvo como "Voz em tempo real". A mensagem de erro do
  Google passa por um filtro que tira a chave, por precaução.
- Testado no simulador: 9 testes do servidor (token, rotas, chave nunca na resposta, `shell` recusado,
  erro em português, sem chave continua a OpenAI, modo local recusa) e 12 da tela (áudio e mensagens).
  Simulação no Chrome com microfone falso e "Google falso": abriu a sessão, mandou o áudio, recebeu o
  pedido "liga a luz da sala", chamou `control_device` pelo servidor, tocou a resposta e salvou as falas.
- Falta testar no aparelho: o Google real (nome do modelo, sotaque, `pt-BR` aceito), o tablet com o
  "Oi, Luna" e a qualidade do áudio no alto-falante do A9+.
- Como testar: criar a chave grátis em aistudio.google.com › Get API key; colocar `GEMINI_API_KEY=` no
  `.env` do servidor; atualizar; Ajustes › Voz › Tempo real; "Oi, Luna, acende a luz da sala".
- Como voltar atrás: apagar a `GEMINI_API_KEY` (ou `VOICE_REALTIME_PROVIDER=openai`) e atualizar.

**Ajuste 1 (2026-12-17): "Funcionou, porém sempre fica ativada, fica ouvindo"**
- Causa: a conversa só terminava depois de 30 s de silêncio total; conversa da sala ou som da TV que o
  Google transcreve zeravam a contagem, então nunca encerrava.
- Mudança: depois de a Luna responder, ela espera 8 s por uma continuação e volta ao "Oi, Luna"
  (como a Alexa). Fala ouvida no meio da frase segura a conversa; limite de 3 min por conversa aberta
  pelo chamado (espera a Luna terminar a frase). Vale também para a voz da OpenAI.
- Testado no simulador (app do tablet simulado): silêncio depois da resposta → encerrou 8,0 s depois e
  devolveu o microfone ao chamado; barulho a cada 5 s (TV) → encerrou no limite de 3 min.
- Falta testar no aparelho: se 8 s é tempo bom para continuar a conversa sem repetir "Oi, Luna".

**Ajuste 2 (2026-12-17): "ela demora para responder, e fica se confundindo pq fica ao lado da tv"**
- Causas prováveis: o som da TV entra no microfone; o Google não percebe quando a pessoa parou de falar
  (demora) e responde ao que a TV diz (confusão). Já existe "TV no mudo enquanto a Luna escuta"
  (Ajustes), que precisa estar ligado com a TV escolhida.
- Mudanças: microfone e token pedidos ao mesmo tempo (a conversa abre mais rápido depois do chamado);
  instrução ao Gemini para não responder TV, música ou conversa entre outras pessoas; TV no mudo segura
  até 200 s (antes voltava com 90 s, no meio de conversas longas); tempos medidos no diagnóstico
  ("conversa abrir" e "Luna começar a responder") e linha do Gemini nas peças configuradas.
- Testado no simulador: conversa simulada registrando os dois tempos; diagnóstico com registro de
  exemplo mostrando as linhas novas; testes da TV e do Gemini passando.
- Falta testar no aparelho: ligar a TV no mudo, usar um dia e rodar o diagnóstico para ver os tempos.

**Ajuste 3 (2026-12-17): "Ele ainda pensa. Não carrega automático quando dou o comando"**
- Causa: com "Oi, Luna, acende a luz" numa frase só, o app do tablet mandava o pedido pelo caminho antigo
  (servidor e voz básica), que fica "pensando"; só com pausa depois do chamado abria a voz em tempo real.
- Mudança (app 1.0.39 + tela): o pedido que vem junto do chamado vai direto para a conversa em tempo real,
  que já envia o texto ao Gemini assim que a sessão abre.
- Testado no simulador: app Android compila e passa nos testes; tela simulada recebendo o chamado com o
  pedido → o Gemini recebeu "acende a luz da sala" na hora.
- Falta testar no aparelho: atualizar o app do tablet para 1.0.39 e dizer tudo numa frase.

**Ajuste 4 (2026-12-17): "Na tela carrega primeiro pensando, depois ouvindo"**
- Causa: enquanto a conversa abria, a tela mostrava "Pensando…"; e o que a pessoa falava nesse tempo era
  descartado (o microfone só ia para o Google depois de a conexão abrir).
- Mudança (só a tela): sem pedido junto do chamado, já mostra "Ouvindo…"; a fala de enquanto conecta
  (até ~7 s) fica guardada e vai para o Google assim que ele fica pronto.
- Testado no simulador: com a conexão atrasada 1,5 s, a tela mostrou "Ouvindo…" e os 16 pedaços de áudio
  guardados foram enviados assim que ficou pronto; nenhum áudio antes da hora.
- Falta testar no aparelho: dizer "Oi, Luna", pausa curta e o pedido, sem esperar a tela.

## Como medir
Rodar o diagnóstico antes e depois de cada etapa e comparar as linhas.
