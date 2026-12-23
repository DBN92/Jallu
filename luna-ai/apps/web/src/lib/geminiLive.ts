import { downsample, floatToPcm16Base64, pcm16Base64ToFloat, rateOf } from './pcm';

/** O que o servidor da Luna devolve para abrir a voz do Gemini (o token é temporário e de uso único). */
export interface GeminiSession {
  provider: 'gemini';
  token: string;
  wsUrl: string;
  setup: Record<string, unknown>;
}

export interface FunctionCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

/** Mensagem do servidor do Gemini, já separada no que a tela precisa (função pura, testada). */
export interface LiveEvent {
  setupComplete: boolean;
  audio: { data: string; rate: number }[];
  inputText: string;
  outputText: string;
  turnComplete: boolean;
  interrupted: boolean;
  calls: FunctionCall[];
  goAway: boolean;
}

export function parseLiveMessage(raw: unknown): LiveEvent {
  const m = (raw ?? {}) as Record<string, any>;
  const sc = (m.serverContent ?? {}) as Record<string, any>;
  const parts = (sc.modelTurn?.parts ?? []) as { inlineData?: { data?: string; mimeType?: string } }[];
  return {
    setupComplete: 'setupComplete' in m,
    audio: parts.filter((p) => p.inlineData?.data).map((p) => ({ data: p.inlineData!.data!, rate: rateOf(p.inlineData!.mimeType) })),
    inputText: typeof sc.inputTranscription?.text === 'string' ? sc.inputTranscription.text : '',
    outputText: typeof sc.outputTranscription?.text === 'string' ? sc.outputTranscription.text : '',
    turnComplete: Boolean(sc.turnComplete),
    interrupted: Boolean(sc.interrupted),
    calls: ((m.toolCall?.functionCalls ?? []) as FunctionCall[]).map((c) => ({ id: String(c.id ?? ''), name: String(c.name ?? ''), args: (c.args ?? {}) as Record<string, unknown> })),
    goAway: 'goAway' in m,
  };
}

/** Motivo do fechamento em português (códigos documentados pelo Google). */
export function closeReason(code: number, reason: string): string | null {
  if (code === 1000) return null;
  if (code === 1007) return 'O Google recusou a configuração da voz (modelo, voz ou idioma). Confira GEMINI_LIVE_MODEL no servidor.';
  if (code === 1008) return /expired|token/i.test(reason) ? 'A sessão de voz expirou. Toque para falar de novo.' : 'O Google recusou a voz (chave, permissão ou sessão parada).';
  if (code === 1011) return 'O Google está sem cota ou com instabilidade agora. Tente de novo em alguns minutos.';
  return 'A conexão de voz caiu.';
}

interface Handlers {
  onOpen: () => void;
  onUserText: (text: string) => void;
  /** Chegou fala do usuário (ainda no meio da frase): a conversa continua */
  onHeard?: () => void;
  onAssistantText: (text: string) => void;
  onSpeaking: (speaking: boolean) => void;
  onToolCall: (call: FunctionCall) => Promise<unknown>;
  onClose: (error: string | null) => void;
}

/**
 * Conversa por voz com o Gemini Live direto do navegador (WebSocket), usando o token temporário que o
 * servidor da Luna criou. Microfone vai em PCM 16 kHz; a voz volta em PCM 24 kHz e é tocada em sequência.
 * Enquanto a Luna fala, o microfone não é enviado (o tablet não se escuta e não se interrompe sozinho).
 */
/** Pedaços de ~0,09 s (4096 amostras a 44–48 kHz): 80 ≈ 7 s */
const EARLY_MAX = 80;

export class GeminiLiveConnection {
  private ws: WebSocket | null = null;
  private ctx: AudioContext | null = null;
  private proc: ScriptProcessorNode | null = null;
  private src: MediaStreamAudioSourceNode | null = null;
  private out: GainNode | null = null;
  private playing = new Set<AudioBufferSourceNode>();
  private nextAt = 0;
  private quietUntil = 0;
  private userBuf = '';
  private botBuf = '';
  private closed = false;
  private ready = false;
  private meters: AnalyserNode[] = [];
  private meterBuf = new Uint8Array(128);
  /** Fala capturada enquanto a conexão abre (enviada assim que o Google estiver pronto) */
  private early: string[] = [];

  constructor(
    private readonly mic: MediaStream,
    private readonly h: Handlers,
  ) {}

  /** Já tem pedido em texto: não guarda a fala do começo */
  private hasText = false;

  /** Liga o microfone antes de a autorização chegar: o que a pessoa fala logo depois do bip fica guardado. */
  listen(hasText = false) {
    if (this.ctx || this.closed) return;
    this.hasText = hasText;
    const ctx = new AudioContext();
    this.ctx = ctx;
    // Medidores de volume (bolinha da Luna): um na voz dela, outro no microfone (este não vai ao alto-falante)
    const outMeter = ctx.createAnalyser();
    const micMeter = ctx.createAnalyser();
    outMeter.fftSize = micMeter.fftSize = 256;
    this.meters = [outMeter, micMeter];
    this.out = ctx.createGain();
    this.out.connect(outMeter);
    outMeter.connect(ctx.destination);
    this.src = ctx.createMediaStreamSource(this.mic);
    this.src.connect(micMeter);
    // ScriptProcessor: funciona no WebView do tablet e no Safari (AudioWorklet exigiria arquivo à parte)
    this.proc = ctx.createScriptProcessor(4096, 1, 1);
    const mute = ctx.createGain();
    mute.gain.value = 0;
    this.src.connect(this.proc);
    this.proc.connect(mute);
    mute.connect(ctx.destination);
    this.proc.onaudioprocess = (e) => {
      if (this.closed || this.playing.size > 0 || Date.now() < this.quietUntil) return;
      const data = floatToPcm16Base64(downsample(e.inputBuffer.getChannelData(0), ctx.sampleRate, 16000));
      if (!this.ready || this.ws?.readyState !== WebSocket.OPEN) {
        // Até ~7 s guardados: o começo da frase não se perde enquanto conecta
        if (!this.hasText && this.early.length < EARLY_MAX) this.early.push(data);
        return;
      }
      this.sendAudio(data);
    };
  }

  connect(session: GeminiSession, initialText?: string) {
    if (this.closed) return;
    const ws = new WebSocket(`${session.wsUrl}?access_token=${encodeURIComponent(session.token)}`);
    this.ws = ws;
    ws.onopen = () => this.send({ setup: session.setup });
    ws.onmessage = async (m) => {
      const text = typeof m.data === 'string' ? m.data : await (m.data as Blob).text();
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        return;
      }
      void this.handle(parseLiveMessage(raw), initialText);
    };
    ws.onclose = (e) => this.finish(closeReason(e.code, e.reason));
    ws.onerror = () => undefined; // o onclose traz o motivo
  }

  private sendAudio(data: string) {
    this.send({ realtimeInput: { audio: { data, mimeType: 'audio/pcm;rate=16000' } } });
  }

  private send(msg: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private async handle(ev: LiveEvent, initialText?: string) {
    if (ev.setupComplete) {
      this.ready = true;
      for (const data of this.early.splice(0)) this.sendAudio(data);
      this.h.onOpen();
      // Pedido falado junto com o “Oi, Luna” segue direto como texto
      if (initialText) {
        this.h.onUserText(initialText);
        this.send({ clientContent: { turns: [{ role: 'user', parts: [{ text: initialText }] }], turnComplete: true } });
      }
    }
    if (ev.inputText) {
      this.userBuf += ev.inputText;
      this.h.onHeard?.();
    }
    if ((ev.audio.length || ev.calls.length || ev.outputText) && this.userBuf.trim()) {
      this.h.onUserText(this.userBuf.trim());
      this.userBuf = '';
    }
    if (ev.outputText) this.botBuf += ev.outputText;
    if (ev.interrupted) this.flush();
    for (const a of ev.audio) this.play(a.data, a.rate);
    for (const call of ev.calls) {
      let output: unknown;
      try {
        output = await this.h.onToolCall(call);
      } catch (err) {
        output = { ok: false, erro: (err as Error).message };
      }
      this.send({ toolResponse: { functionResponses: [{ id: call.id, name: call.name, response: { output } }] } });
    }
    if (ev.turnComplete) {
      if (this.userBuf.trim()) this.h.onUserText(this.userBuf.trim());
      if (this.botBuf.trim()) this.h.onAssistantText(this.botBuf.trim());
      this.userBuf = '';
      this.botBuf = '';
    }
    if (ev.goAway) this.close();
  }

  private play(b64: string, rate: number) {
    const ctx = this.ctx;
    if (!ctx || !this.out) return;
    const samples = pcm16Base64ToFloat(b64);
    if (!samples.length) return;
    const buf = ctx.createBuffer(1, samples.length, rate);
    buf.copyToChannel(samples, 0);
    const node = ctx.createBufferSource();
    node.buffer = buf;
    node.connect(this.out);
    const at = Math.max(ctx.currentTime + 0.03, this.nextAt);
    node.start(at);
    this.nextAt = at + buf.duration;
    if (this.playing.size === 0) this.h.onSpeaking(true);
    this.playing.add(node);
    node.onended = () => {
      this.playing.delete(node);
      if (this.playing.size === 0) {
        this.quietUntil = Date.now() + 350; // eco do alto-falante some antes de voltar a ouvir
        this.h.onSpeaking(false);
      }
    };
  }

  /** Para a fala atual (interrupção pelo toque ou pelo Gemini). */
  flush() {
    for (const n of this.playing) {
      n.onended = null;
      try {
        n.stop();
      } catch {
        /* já parou */
      }
    }
    const was = this.playing.size > 0;
    this.playing.clear();
    this.nextAt = 0;
    if (was) this.h.onSpeaking(false);
  }

  /** Volume atual (0..1) da conversa, para animar a bolinha. */
  level(): number {
    let max = 0;
    for (const a of this.meters) {
      a.getByteTimeDomainData(this.meterBuf);
      for (const v of this.meterBuf) max = Math.max(max, Math.abs(v - 128) / 128);
    }
    return Math.min(1, max * 2.2);
  }

  /** Destrava o som se o navegador bloqueou (precisa de um toque). */
  resume() {
    return this.ctx?.resume();
  }

  get audioBlocked() {
    return this.ctx?.state === 'suspended';
  }

  close() {
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) this.ws.close(1000);
    this.finish(null);
  }

  private finish(error: string | null) {
    if (this.closed) return;
    this.closed = true;
    this.ready = false;
    this.flush();
    if (this.proc) this.proc.onaudioprocess = null;
    this.proc?.disconnect();
    this.src?.disconnect();
    this.ctx?.close().catch(() => undefined);
    this.h.onClose(error);
  }
}
