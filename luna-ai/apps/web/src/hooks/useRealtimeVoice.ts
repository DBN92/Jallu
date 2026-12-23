import { useCallback, useEffect, useRef, useState } from 'react';
import type { AssistantState } from '@luna/shared';
import { api, errorMessage } from '../services/api';
import { isThanks, isWakeCall } from '../lib/text';
import { acquireScreen, releaseScreen } from '../lib/wakeLock';
import { useCameras } from '../stores/cameras';
import { useRecados } from '../stores/recados';
import { useLocation } from '../stores/location';
import { useSettings } from '../stores/settings';
import { GeminiLiveConnection, type GeminiSession } from '../lib/geminiLive';
import { diag } from '../lib/diag';

interface OpenAISession {
  provider?: 'openai';
  clientSecret: string;
  model: string;
}

/** Serviço da última conversa (no primeiro uso, o mais comum) */
let lastProvider: 'gemini' | 'openai' = 'gemini';

/** Depois de a Luna responder, quanto tempo espera uma continuação antes de voltar ao “Oi, Luna” */
export const FOLLOW_UP_MS = 8000;
/** Limite de uma conversa aberta pelo chamado: depois disso volta ao “Oi, Luna” (ex.: TV ligada respondendo) */
export const MAX_SESSION_MS = 3 * 60_000;

/**
 * Voz avançada: OpenAI Realtime via WebRTC, ou Gemini Live via WebSocket (quando o servidor tem GEMINI_API_KEY).
 * O backend emite um token efêmero e executa (com validação) as ferramentas pedidas pelo modelo.
 */
export function useRealtimeVoice(opts: {
  onState: (s: AssistantState) => void;
  onTranscript: (role: 'user' | 'assistant', text: string) => void;
  conversationId: string | null;
  onConversation: (id: string) => void;
  /** Modo "Luna": só responde quando chamada pelo nome (ou logo após responder). */
  wakeWord?: boolean;
  /** Encerra a sessão após este tempo sem conversa (economia em aparelhos sempre ligados). */
  autoStopMs?: number;
  /** O navegador bloqueou o som (falta um toque na tela). */
  onAudioBlocked?: () => void;
}) {
  const [active, setActive] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const levelRef = useRef(0);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const geminiRef = useRef<GeminiLiveConnection | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const micRef = useRef<MediaStream | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const pendingOutputs = useRef(0);
  /** A OpenAI só aceita uma resposta por vez: se uma estiver em andamento, a próxima espera ela acabar */
  const responseActive = useRef(false);
  /** Agradeceu: encerra a conversa assim que a Luna terminar de responder */
  const endAfterReply = useRef(false);
  const wantResponse = useRef(false);
  const followUntil = useRef(0);
  const idleTimer = useRef<number | null>(null);
  const capTimer = useRef<number | null>(null);
  /** Medidas de tempo para o diagnóstico de voz */
  const startedAt = useRef(0);
  const heardAt = useRef(0);
  const speakingRef = useRef(false);
  const wakeLockRef = useRef<boolean | null>(null);
  const wakeRef = useRef(Boolean(opts.wakeWord));
  wakeRef.current = Boolean(opts.wakeWord);
  const convRef = useRef(opts.conversationId);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  convRef.current = opts.conversationId;

  const saveTranscript = useCallback(async (role: 'user' | 'assistant', text: string) => {
    optsRef.current.onTranscript(role, text);
    try {
      const r = await api<{ conversationId: string }>('/api/voice/transcript', { body: { role, text, conversationId: convRef.current ?? undefined } });
      if (r.conversationId !== convRef.current) {
        convRef.current = r.conversationId;
        optsRef.current.onConversation(r.conversationId);
      }
    } catch {
      /* histórico é melhor esforço */
    }
  }, []);

  const send = (event: Record<string, unknown>) => {
    if (dcRef.current?.readyState === 'open') dcRef.current.send(JSON.stringify(event));
  };

  const requestResponse = () => {
    if (responseActive.current) wantResponse.current = true;
    else send({ type: 'response.create' });
  };

  const stop = useCallback(() => {
    if (idleTimer.current) clearTimeout(idleTimer.current);
    idleTimer.current = null;
    if (capTimer.current) clearTimeout(capTimer.current);
    capTimer.current = null;
    speakingRef.current = false;
    responseActive.current = false;
    wantResponse.current = false;
    endAfterReply.current = false;
    pendingOutputs.current = 0;
    if (wakeLockRef.current) {
      releaseScreen();
      wakeLockRef.current = null;
    }
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    const g = geminiRef.current;
    geminiRef.current = null;
    g?.close();
    dcRef.current?.close();
    pcRef.current?.close();
    micRef.current?.getTracks().forEach((t) => t.stop());
    ctxRef.current?.close().catch(() => undefined);
    if (audioRef.current) audioRef.current.srcObject = null;
    pcRef.current = null;
    dcRef.current = null;
    micRef.current = null;
    setActive(false);
    setConnecting(false);
    levelRef.current = 0;
    optsRef.current.onState('idle');
  }, []);
  // Usado de dentro dos eventos da sessão (encerrar depois do agradecimento)
  const stopRef = useRef(stop);
  stopRef.current = stop;

  /**
   * Reinicia o contador de inatividade (somente com autoStopMs). Depois de a Luna responder, espera só
   * FOLLOW_UP_MS por uma continuação: conversa da sala ou TV não deixam a escuta ligada para sempre.
   */
  const bumpIdle = (afterReply = false) => {
    const max = optsRef.current.autoStopMs;
    if (!max) return;
    const ms = afterReply ? Math.min(max, FOLLOW_UP_MS) : max;
    if (idleTimer.current) clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(() => {
      if (speakingRef.current || pendingOutputs.current > 0) bumpIdle(afterReply);
      else stop();
    }, ms);
  };

  const meter = (streams: MediaStream[]) => {
    const ctx = new AudioContext();
    ctxRef.current = ctx;
    const analysers = streams.map((s) => {
      const a = ctx.createAnalyser();
      a.fftSize = 256;
      ctx.createMediaStreamSource(s).connect(a);
      return a;
    });
    const buf = new Uint8Array(128);
    const tick = () => {
      let max = 0;
      for (const a of analysers) {
        a.getByteTimeDomainData(buf);
        for (const v of buf) max = Math.max(max, Math.abs(v - 128) / 128);
      }
      levelRef.current = Math.min(1, max * 2.2);
      rafRef.current = requestAnimationFrame(tick);
    };
    tick();
  };

  /** Executa a ferramenta pedida pela IA no servidor da Luna (que valida tudo). */
  const runTool = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
    try {
      const needsLocation = name === 'get_weather' && useSettings.getState().useGps;
      const location = needsLocation ? ((await useLocation.getState().request()) ?? undefined) : undefined;
      const r = await api<{ output: unknown; ui?: { cameraIds?: string[]; open?: 'recorder' | 'recados' } }>('/api/voice/tools', { body: { name, arguments: args, location } });
      // Comandos da casa com parte visual: abre a câmera ou os recados na tela
      if (r.ui?.cameraIds?.length) useCameras.getState().open(r.ui.cameraIds);
      if (r.ui?.open) useRecados.getState().open(r.ui.open === 'recorder' ? 'recorder' : 'player');
      return r.output;
    } catch (err) {
      return { ok: false, erro: errorMessage(err) };
    }
  };

  /** Gemini Live: mesmos estados e histórico da voz da OpenAI. */
  const prepareGemini = (mic: MediaStream, initialText?: string) => {
    const conn = new GeminiLiveConnection(mic, {
      onOpen: () => {
        diag(`voz em tempo real: pronta em ${Date.now() - startedAt.current} ms`);
        setActive(true);
        setConnecting(false);
        optsRef.current.onState(initialText ? 'processing' : 'listening');
        bumpIdle();
        if (conn.audioBlocked) void conn.resume()?.then(() => conn.audioBlocked && optsRef.current.onAudioBlocked?.());
        const tick = () => {
          levelRef.current = conn.level();
          rafRef.current = requestAnimationFrame(tick);
        };
        tick();
      },
      onUserText: (text) => {
        bumpIdle();
        if (isThanks(text)) {
          endAfterReply.current = true;
          setTimeout(() => endAfterReply.current && stopRef.current(), 8000);
        }
        optsRef.current.onState('processing');
        void saveTranscript('user', text);
      },
      onHeard: () => {
        heardAt.current = Date.now();
        bumpIdle();
      },
      onAssistantText: (text) => void saveTranscript('assistant', text),
      onSpeaking: (on) => {
        speakingRef.current = on;
        if (on && heardAt.current) {
          diag(`voz em tempo real: respondeu em ${Date.now() - heardAt.current} ms`);
          heardAt.current = 0;
        }
        if (on) return optsRef.current.onState('speaking');
        followUntil.current = Date.now() + 15_000;
        if (endAfterReply.current) {
          endAfterReply.current = false;
          setTimeout(() => stopRef.current(), 400);
          return;
        }
        bumpIdle(true);
        optsRef.current.onState('listening');
      },
      onToolCall: async (call) => {
        optsRef.current.onState('acting');
        pendingOutputs.current++;
        try {
          return await runTool(call.name, call.args);
        } finally {
          pendingOutputs.current--;
        }
      },
      onClose: (err) => {
        if (geminiRef.current !== conn) return;
        if (err) setError(err);
        stopRef.current();
      },
    });
    geminiRef.current = conn;
    conn.listen(Boolean(initialText));
    return conn;
  };

  const handleEvent = async (ev: { type: string; [k: string]: unknown }) => {
    switch (ev.type) {
      case 'input_audio_buffer.speech_started':
        bumpIdle();
        optsRef.current.onState('listening');
        break;
      case 'input_audio_buffer.speech_stopped':
        if (!wakeRef.current) optsRef.current.onState('processing');
        break;
      case 'output_audio_buffer.started':
        speakingRef.current = true;
        optsRef.current.onState('speaking');
        break;
      case 'output_audio_buffer.stopped':
      case 'output_audio_buffer.cleared':
        // Após a Luna falar, aceita continuação sem precisar dizer "Luna" de novo
        followUntil.current = Date.now() + 15_000;
        speakingRef.current = false;
        if (endAfterReply.current) {
          endAfterReply.current = false;
          setTimeout(() => stopRef.current(), 400);
          break;
        }
        bumpIdle(true);
        optsRef.current.onState('listening');
        break;
      case 'conversation.item.input_audio_transcription.completed': {
        const text = typeof ev.transcript === 'string' ? ev.transcript.trim() : '';
        if (text && isThanks(text)) {
          endAfterReply.current = true;
          // Se a resposta falada não vier, encerra mesmo assim
          setTimeout(() => endAfterReply.current && stopRef.current(), 8000);
        }
        if (!wakeRef.current) {
          if (text) void saveTranscript('user', text);
          break;
        }
        const called = isWakeCall(text);
        if (text && (called || Date.now() < followUntil.current)) {
          optsRef.current.onState('processing');
          void saveTranscript('user', text);
          requestResponse();
        } else {
          // Fala não dirigida à Luna: descarta do contexto e não salva (privacidade)
          if (typeof ev.item_id === 'string') send({ type: 'conversation.item.delete', item_id: ev.item_id });
          optsRef.current.onState('listening');
        }
        break;
      }
      case 'response.output_audio_transcript.done':
      case 'response.audio_transcript.done':
        if (typeof ev.transcript === 'string' && ev.transcript.trim()) void saveTranscript('assistant', ev.transcript.trim());
        break;
      case 'response.created':
        responseActive.current = true;
        break;
      case 'response.done':
        responseActive.current = false;
        if (wantResponse.current && pendingOutputs.current === 0) {
          wantResponse.current = false;
          send({ type: 'response.create' });
        }
        break;
      case 'response.function_call_arguments.done': {
        optsRef.current.onState('acting');
        pendingOutputs.current++;
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(String(ev.arguments ?? '{}'));
        } catch {
          /* argumentos inválidos */
        }
        const output = await runTool(String(ev.name), args);
        send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: ev.call_id, output: JSON.stringify(output) } });
        pendingOutputs.current--;
        if (pendingOutputs.current === 0) requestResponse();
        break;
      }
      case 'error':
        // Pediu resposta com outra ainda em andamento: tenta de novo quando ela acabar (não é erro para o usuário)
        if ((ev.error as { code?: string })?.code === 'conversation_already_has_active_response') {
          wantResponse.current = true;
          break;
        }
        setError(String((ev.error as { message?: string })?.message ?? 'Erro na sessão de voz.'));
        break;
    }
  };

  const start = useCallback(async (initialText?: string) => {
    if (active || connecting) return;
    setError(null);
    setConnecting(true);
    // Sem pedido junto: já mostra “Ouvindo” (o que a pessoa falar enquanto conecta fica guardado)
    optsRef.current.onState(initialText ? 'processing' : 'listening');
    try {
      startedAt.current = Date.now();
      // Microfone e token ao mesmo tempo: a conversa abre mais rápido depois do “Oi, Luna”
      const micP = navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      const sessionP = api<OpenAISession | GeminiSession>('/api/voice/realtime/session', { body: { wakeWord: wakeRef.current } });
      sessionP.catch(() => undefined);
      const mic = await micP;
      micRef.current = mic;
      const micMs = Date.now() - startedAt.current;
      // Da última vez era o Gemini: já escuta enquanto a autorização não chega
      let conn = lastProvider === 'gemini' && 'WebSocket' in window ? prepareGemini(mic, initialText) : null;
      const session = await sessionP;
      // Encerraram a conversa enquanto a autorização vinha
      if (micRef.current !== mic) return;
      lastProvider = session.provider ?? 'openai';
      diag(`voz em tempo real: microfone em ${micMs} ms, autorização em ${Date.now() - startedAt.current} ms`);
      followUntil.current = Date.now() + 15_000; // logo ao abrir, já pode falar sem "Luna"
      wakeLockRef.current = true;
      void acquireScreen();
      if (optsRef.current.autoStopMs) {
        // Espera a Luna terminar a frase antes de encerrar pelo limite
        const cap = () => {
          capTimer.current = window.setTimeout(() => (speakingRef.current || pendingOutputs.current > 0 ? cap() : stopRef.current()), capTimer.current ? 2000 : MAX_SESSION_MS);
        };
        cap();
      }
      if (session.provider === 'gemini') {
        if (!('WebSocket' in window)) throw new Error('Este navegador não suporta a voz em tempo real.');
        conn ??= prepareGemini(mic, initialText);
        conn.connect(session, initialText);
        return;
      }
      if (conn) {
        geminiRef.current = null;
        conn.close();
        conn = null;
      }
      if (!('RTCPeerConnection' in window)) throw new Error('Este navegador não suporta WebRTC.');

      const pc = new RTCPeerConnection();
      pcRef.current = pc;
      const audio = audioRef.current ?? new Audio();
      audio.autoplay = true;
      (audio as HTMLAudioElement & { playsInline: boolean }).playsInline = true;
      audioRef.current = audio;
      pc.ontrack = (e) => {
        audio.srcObject = e.streams[0]!;
        void audio.play().catch(() => optsRef.current.onAudioBlocked?.());
        meter([mic, e.streams[0]!]);
      };
      pc.addTrack(mic.getAudioTracks()[0]!, mic);
      const dc = pc.createDataChannel('oai-events');
      dcRef.current = dc;
      dc.onmessage = (m) => {
        try {
          void handleEvent(JSON.parse(m.data as string));
        } catch {
          /* ignora */
        }
      };
      dc.onopen = () => {
        setActive(true);
        setConnecting(false);
        optsRef.current.onState('listening');
        bumpIdle();
        // Pedido falado junto com a palavra de ativação ("Oi, Luna, acenda a luz") segue direto
        if (initialText) {
          void saveTranscript('user', initialText);
          send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: initialText }] } });
          requestResponse();
          optsRef.current.onState('processing');
        }
      };
      pc.onconnectionstatechange = () => {
        if (['failed', 'disconnected', 'closed'].includes(pc.connectionState)) {
          if (pc.connectionState === 'failed') setError('A conexão de voz caiu.');
          stop();
        }
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const res = await fetch('https://api.openai.com/v1/realtime/calls', {
        method: 'POST',
        body: offer.sdp,
        headers: { Authorization: `Bearer ${session.clientSecret}`, 'Content-Type': 'application/sdp' },
      });
      if (!res.ok) throw new Error(`A OpenAI recusou a conexão de voz (${res.status}).`);
      await pc.setRemoteDescription({ type: 'answer', sdp: await res.text() });
    } catch (err) {
      const e = err as Error;
      setError(e.name === 'NotAllowedError' ? 'Permissão do microfone negada.' : errorMessage(err));
      stop();
      optsRef.current.onState('error');
      setTimeout(() => optsRef.current.onState('idle'), 3000);
    }
  }, [active, connecting, stop]);

  /** Interrompe a fala atual da Luna. */
  const interrupt = useCallback(() => {
    if (geminiRef.current) return geminiRef.current.flush();
    send({ type: 'response.cancel' });
    send({ type: 'output_audio_buffer.clear' });
  }, []);

  useEffect(() => () => stop(), [stop]);

  return { active, connecting, error, levelRef, start, stop, interrupt };
}
