import { AppError, ServiceUnavailableError } from '../../lib/errors';

type FetchLike = typeof fetch;

/** Vozes prontas do Gemini (a lista completa muda; estas são as mais estáveis). */
export const GEMINI_VOICES = ['Kore', 'Aoede', 'Leda', 'Zephyr', 'Puck', 'Charon', 'Fenrir', 'Orus'];

const WS_URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';

interface JsonSchema {
  type?: string;
  description?: string;
  enum?: readonly string[];
  items?: JsonSchema;
  properties?: Record<string, JsonSchema>;
  required?: readonly string[];
  minimum?: number;
  maximum?: number;
}

/** JSON Schema das ferramentas da Luna → Schema do Gemini (subconjunto OpenAPI, tipos em maiúsculas). */
export function toGeminiSchema(s: JsonSchema): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (s.type) out.type = s.type.toUpperCase();
  if (s.description) out.description = s.description;
  if (s.enum) out.enum = [...s.enum];
  if (s.minimum !== undefined) out.minimum = s.minimum;
  if (s.maximum !== undefined) out.maximum = s.maximum;
  if (s.items) out.items = toGeminiSchema(s.items);
  if (s.properties) {
    out.properties = Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, toGeminiSchema(v)]));
    if (s.required?.length) out.required = [...s.required];
  }
  return out;
}

/** Gemini recusa objeto sem propriedades: ferramentas sem parâmetros vão sem "parameters". */
export function toFunctionDeclarations(tools: { name: string; description: string; parameters?: object }[]) {
  return tools.map((t) => {
    const p = t.parameters as JsonSchema | undefined;
    const hasProps = p?.properties && Object.keys(p.properties).length > 0;
    return { name: t.name, description: t.description, ...(hasProps ? { parameters: toGeminiSchema(p) } : {}) };
  });
}

/**
 * Voz em tempo real pelo Gemini Live (Google). A chave fica no servidor; o navegador recebe um token
 * temporário de uso único, com a configuração (modelo, instruções, ferramentas) travada aqui.
 * Docs: https://ai.google.dev/gemini-api/docs/ephemeral-tokens
 */
export class GeminiLiveClient {
  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly fetchImpl: FetchLike = fetch,
    private readonly baseUrl = 'https://generativelanguage.googleapis.com/v1beta',
  ) {}

  get configured() {
    return Boolean(this.apiKey);
  }

  /** Configuração da sessão (a mesma vai no token e na primeira mensagem do navegador). */
  buildSetup(session: { instructions: string; voice: string; tools: ReturnType<typeof toFunctionDeclarations> }) {
    return {
      model: `models/${this.model.replace(/^models\//, '')}`,
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: session.voice } }, languageCode: 'pt-BR' },
      },
      systemInstruction: { parts: [{ text: session.instructions }] },
      tools: [{ functionDeclarations: session.tools }],
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      // Fim da fala rápido; início menos sensível (barulho da casa e TV não interrompem)
      realtimeInputConfig: { automaticActivityDetection: { startOfSpeechSensitivity: 'START_SENSITIVITY_LOW', endOfSpeechSensitivity: 'END_SENSITIVITY_HIGH', prefixPaddingMs: 200, silenceDurationMs: 600 } },
      contextWindowCompression: { slidingWindow: {} },
    };
  }

  async createSession(session: { instructions: string; voice: string; tools: ReturnType<typeof toFunctionDeclarations> }, now = Date.now()) {
    if (!this.configured) throw new ServiceUnavailableError('gemini', 'Configure GEMINI_API_KEY no servidor para usar a voz do Gemini.');
    const setup = this.buildSetup(session);
    const res = await this.fetchImpl(`${this.baseUrl}/auth_tokens`, {
      method: 'POST',
      headers: { 'x-goog-api-key': this.apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        uses: 1,
        expireTime: new Date(now + 30 * 60_000).toISOString(),
        newSessionExpireTime: new Date(now + 60_000).toISOString(),
        bidiGenerateContentSetup: setup,
      }),
      signal: AbortSignal.timeout(15_000),
    }).catch(() => {
      throw new ServiceUnavailableError('gemini', 'Sem conexão com o Google para iniciar a voz do Gemini.');
    });
    if (!res.ok) {
      // A mensagem do Google vai para a tela: nunca deixar a chave aparecer nela
      const text = (await res.text().catch(() => '')).split(this.apiKey).join('***');
      throw new AppError(502, `O Google recusou a sessão de voz (${res.status}). ${text.slice(0, 200)}`, 'realtime_error');
    }
    const data = (await res.json()) as { name?: string };
    if (!data.name) throw new AppError(502, 'O Google não devolveu o token da sessão de voz.', 'realtime_error');
    return { provider: 'gemini' as const, token: data.name, wsUrl: WS_URL, model: this.model, setup };
  }
}
