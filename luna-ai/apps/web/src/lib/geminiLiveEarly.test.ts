import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeminiLiveConnection } from './geminiLive';

/** Áudio e WebSocket de mentira: só o necessário para ver o que é enviado */
function setup() {
  const procs: { onaudioprocess: ((e: unknown) => void) | null }[] = [];
  const sockets: { sent: string[]; readyState: number; onopen?: () => void; onmessage?: (m: { data: string }) => Promise<void>; url: string }[] = [];
  const node = () => ({ connect: vi.fn(), disconnect: vi.fn(), gain: { value: 1 }, fftSize: 0 });
  vi.stubGlobal('AudioContext', class {
    sampleRate = 16000;
    destination = {};
    createAnalyser = node;
    createGain = node;
    createMediaStreamSource = node;
    createScriptProcessor = () => {
      const p = { ...node(), onaudioprocess: null };
      procs.push(p);
      return p;
    };
    close = () => Promise.resolve();
  });
  vi.stubGlobal('WebSocket', class {
    static OPEN = 1;
    sent: string[] = [];
    readyState = 1;
    constructor(public url: string) { sockets.push(this as never); }
    send(s: string) { this.sent.push(s); }
    close() { this.readyState = 3; }
  });
  const h = { onOpen: vi.fn(), onUserText: vi.fn(), onBotText: vi.fn(), onSpeaking: vi.fn(), onToolCall: vi.fn(), onClose: vi.fn() };
  const conn = new GeminiLiveConnection({} as MediaStream, h as never);
  const speak = () => procs[0]!.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array(160).fill(0.5) } });
  return { conn, h, speak, sockets };
}
const session = { provider: 'gemini', token: 't', wsUrl: 'wss://x', model: 'm', setup: { model: 'm' } } as never;
const audios = (sent: string[]) => sent.filter((s) => s.includes('realtimeInput')).length;

describe('fala antes de a conexão abrir', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('guarda o que foi dito antes da autorização e envia quando o Google fica pronto', async () => {
    const { conn, h, speak, sockets } = setup();
    conn.listen();
    speak();
    speak();
    expect(sockets).toHaveLength(0);
    conn.connect(session);
    sockets[0]!.onopen!();
    speak();
    expect(audios(sockets[0]!.sent)).toBe(0);
    await sockets[0]!.onmessage!({ data: JSON.stringify({ setupComplete: {} }) });
    expect(h.onOpen).toHaveBeenCalledOnce();
    expect(audios(sockets[0]!.sent)).toBe(3);
  });

  it('com o pedido já em texto não manda a fala do começo', async () => {
    const { conn, speak, sockets } = setup();
    conn.listen(true);
    speak();
    conn.connect(session, 'acende a luz');
    await sockets[0]!.onmessage!({ data: JSON.stringify({ setupComplete: {} }) });
    expect(audios(sockets[0]!.sent)).toBe(0);
    expect(sockets[0]!.sent.some((s) => s.includes('acende a luz'))).toBe(true);
  });

  it('encerrada antes da autorização, não abre conexão', () => {
    const { conn, sockets } = setup();
    conn.listen();
    conn.close();
    conn.connect(session);
    expect(sockets).toHaveLength(0);
  });
});
