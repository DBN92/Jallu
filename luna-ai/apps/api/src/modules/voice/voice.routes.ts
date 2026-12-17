import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { voiceToolSchema } from '@luna/shared';
import { cookieOrToken, requireAuth } from '../../middleware/auth';
import { AppError } from '../../lib/errors';
import { truncate } from '../../lib/text';
import { TOOL_DEFINITIONS } from '../ai/tools';
import { buildSystemPrompt } from '../ai/prompt';
import { GEMINI_VOICES, toFunctionDeclarations } from '../../integrations/gemini/live.client';

/**
 * Na voz em tempo real, os comandos que só a Luna conhece (câmeras, listas, recados, lava e seca,
 * caixa de areia, garagem) passam por esta ferramenta, que usa o mesmo entendimento do chat.
 */
const LUNA_COMMAND = {
  type: 'function',
  name: 'luna_comando',
  description:
    'Executa pedidos da casa que as outras ferramentas não cobrem: abrir ou mostrar câmeras; lista de compras, o que tem em casa e notas; recados em vídeo (gravar ou ver); lava e seca; caixa de areia dos gatos; garagem e portão (só consultar). Passe o pedido exatamente como o usuário falou, em português. Fale ao usuário a “resposta” devolvida.',
  parameters: { type: 'object', properties: { pedido: { type: 'string', description: 'O pedido do usuário, como ele falou' } }, required: ['pedido'] },
};

const VOICES = ['marin', 'cedar', 'alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse'];

export async function voiceRoutes(app: FastifyInstance) {
  const { voice, gemini, settings, memory, tools, chat } = app.services;
  // Qual serviço faz a voz em tempo real (auto: Gemini se houver a chave, senão OpenAI)
  const pick = app.env.VOICE_REALTIME_PROVIDER;
  const provider: 'openai' | 'gemini' = pick === 'gemini' || (pick === 'auto' && gemini.configured) ? 'gemini' : 'openai';
  const realtimeReady = provider === 'gemini' ? gemini.configured : voice.configured;

  app.get('/api/voice/capabilities', { preHandler: requireAuth }, async () => ({
    realtime: realtimeReady,
    realtimeProvider: provider,
    cloudTranscription: voice.transcribeConfigured,
    realtimeVoices: provider === 'gemini' ? GEMINI_VOICES : VOICES,
  }));

  /**
   * Provisiona uma sessão efêmera para a OpenAI Realtime (WebRTC).
   * A chave permanente nunca sai do servidor; as ferramentas são definidas aqui.
   */
  app.post('/api/voice/realtime/session', { preHandler: requireAuth, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const { wakeWord } = z.object({ wakeWord: z.boolean().default(false) }).parse(req.body ?? {});
    const s = await settings.get(req.user!.id);
    if (s.aiMode === 'local') throw new AppError(409, 'A voz avançada usa a nuvem. Mude o modo de IA para híbrido ou nuvem em Configurações.', 'local_only');
    const instructions = buildSystemPrompt({
      userName: req.user!.displayName,
      now: new Intl.DateTimeFormat('pt-BR', { timeZone: app.env.TZ, dateStyle: 'full', timeStyle: 'short' }).format(new Date()),
      memories: s.allowCloudMemory ? await memory.promptContext(req.user!.id) : null,
      summary: null,
      cloud: true,
      voice: true,
    });
    const fullInstructions = `${instructions}\nFale com voz calorosa e natural, em português do Brasil. Seja breve: respostas faladas de no máximo 2 ou 3 frases, a menos que o usuário peça detalhes. Se o usuário só agradecer ou se despedir, responda apenas algo curto como “De nada!”: a conversa termina em seguida.${wakeWord ? ' O usuário chama você dizendo "Luna"; ignore a palavra de chamada e responda ao pedido.' : ''}`;
    const fns = [...TOOL_DEFINITIONS.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters })), LUNA_COMMAND];
    if (provider === 'gemini') {
      return gemini.createSession({
        // No Gemini o chamado “Luna” não segura a resposta: tudo que for dito na sessão é respondido
        instructions: `${fullInstructions} Responda sempre em português do Brasil. Ao usar uma ferramenta, espere o resultado antes de dizer que fez. A TV fica perto do tablet: se ouvir algo que claramente não é um pedido para você (TV, música, pessoas conversando entre si), não responda nada.`,
        voice: GEMINI_VOICES.includes(s.realtimeVoice) ? s.realtimeVoice : 'Kore',
        tools: toFunctionDeclarations(fns),
      });
    }
    const r = await voice.createRealtimeSecret({
      instructions: fullInstructions,
      wakeWord,
      voice: VOICES.includes(s.realtimeVoice) ? s.realtimeVoice : 'marin',
      tools: fns,
    });
    return { provider: 'openai' as const, ...r };
  });

  /** O navegador repassa chamadas de função da sessão Realtime; o backend valida e executa. */
  app.post('/api/voice/tools', { preHandler: requireAuth, config: { rateLimit: { max: 40, timeWindow: '1 minute' } } }, async (req) => {
    const body = voiceToolSchema.parse(req.body);
    if (body.name === LUNA_COMMAND.name) {
      const pedido = String(body.arguments.pedido ?? '').slice(0, 500);
      const r = await chat.quickCommand(req.user!, pedido, body.location);
      if (!r.handled) return { output: { ok: false, resposta: 'Esse pedido não é um comando da casa; responda você mesma.' } };
      // A tela faz a parte visual (abrir câmera, abrir recados) ao receber “ui”
      const cameraIds = r.actions.filter((a) => a.tool === 'show_camera' && a.ok).flatMap((a) => a.entityIds ?? []);
      const open = r.actions.some((a) => a.tool === 'record_message') ? 'recorder' : r.actions.some((a) => a.tool === 'show_recados') ? 'recados' : undefined;
      return { output: { ok: true, resposta: r.reply }, ui: { cameraIds, open } };
    }
    if (!TOOL_DEFINITIONS.some((t) => t.name === body.name)) throw new AppError(400, 'Ferramenta não permitida.', 'tool_not_allowed');
    const outcome = await tools.execute(body.name, body.arguments, { userId: req.user!.id, source: 'voice', location: body.location, cloud: true });
    return outcome;
  });

  /** Guarda transcrições da voz em tempo real no histórico de conversas. */
  app.post('/api/voice/transcript', { preHandler: requireAuth }, async (req) => {
    const body = z
      .object({ conversationId: z.string().max(64).optional(), role: z.enum(['user', 'assistant']), text: z.string().trim().min(1).max(4000) })
      .parse(req.body);
    let conversationId = body.conversationId;
    if (conversationId) {
      const ok = await app.db.conversation.findFirst({ where: { id: conversationId, userId: req.user!.id } });
      if (!ok) conversationId = undefined;
    }
    if (!conversationId) {
      conversationId = (await app.db.conversation.create({ data: { userId: req.user!.id, title: `🎙️ ${truncate(body.text, 55)}` } })).id;
    }
    await app.db.message.create({ data: { conversationId, role: body.role, content: body.text, channel: 'voice', provider: body.role === 'assistant' ? `${provider}-realtime` : null } });
    await app.db.conversation.update({ where: { id: conversationId }, data: { updatedAt: new Date() } });
    return { conversationId };
  });

  /** Transcrição em nuvem (alternativa quando o navegador não oferece reconhecimento de fala). */
  // O app Android também manda o pedido gravado junto com o “Oi, Luna” (token do app)
  app.post('/api/voice/transcribe', { preHandler: cookieOrToken, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const s = await settings.get(req.user!.id);
    if (!s.allowCloudTranscription) throw new AppError(403, 'Ative “Permitir transcrição na nuvem” em Configurações para usar este recurso.', 'cloud_transcription_disabled');
    const file = await req.file();
    if (!file) throw new AppError(400, 'Nenhum áudio enviado.', 'no_audio');
    const buf = await file.toBuffer();
    if (buf.length < 1000) throw new AppError(400, 'Áudio muito curto.', 'audio_short');
    const text = await voice.transcribe(buf, file.mimetype || 'audio/webm', file.filename || 'audio.webm');
    return { text };
  });
}
