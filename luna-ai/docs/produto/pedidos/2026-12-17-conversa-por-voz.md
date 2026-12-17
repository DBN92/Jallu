# Conversa por voz melhor com a Luna

- **Data:** 2026-12-17 · **Status:** diagnóstico · **Projeto:** luna-ai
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

## Como medir
Rodar o diagnóstico antes e depois de cada etapa e comparar as linhas.
