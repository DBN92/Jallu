import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { CameraDto, PtzAction } from '@luna/shared';
import { ONVIF_PORTS, OnvifClient, OnvifError } from '../../integrations/onvif/onvif-client';
import type { Db } from '../../lib/db';
import { AppError, badRequest, notFound } from '../../lib/errors';
import { PROJECT_ROOT } from '../../config/env';
import { TsRelay } from './ts-relay';

export const DIRECT_PREFIX = 'camera.luna_';
const IDLE_MS = 45_000;
/** Câmera pela nuvem Tuya demora mais para abrir (WebRTC): fica ligada 5 min depois de usada, e reabrir é na hora */
const IDLE_TUYA_MS = 5 * 60_000;
const SEGMENT_RE = /^(index\.m3u8|seg\d{1,6}\.ts)$/;

export interface DirectCameraInput {
  name: string;
  url: string;
  username?: string | null;
  password?: string | null;
  transport: 'udp' | 'tcp';
}

/** Dados mostrados ao administrador (sem a senha). */
export interface DirectCameraInfo {
  id: string;
  entityId: string;
  name: string;
  url: string;
  username: string | null;
  hasPassword: boolean;
  transport: 'udp' | 'tcp';
  /** Porta ONVIF ativa (movimento) ou null */
  onvifPort: number | null;
  /** Área analisada para gestos (0–1) ou null = imagem inteira */
  gestureZone: Zone | null;
}

export interface Zone {
  x: number;
  y: number;
  w: number;
  h: number;
}

const parseZone = (z: string | null): Zone | null => {
  try {
    const v = z ? (JSON.parse(z) as Zone) : null;
    return v && [v.x, v.y, v.w, v.h].every((n) => typeof n === 'number' && n >= 0 && n <= 1) && v.w > 0.02 && v.h > 0.02 ? v : null;
  } catch {
    return null;
  }
};

const DOWN_AFTER = 3;
const DOWN_MS = 5 * 60_000;
/** Conexão aberta mas sem foto nova há este tempo = travada: fecha, e o próximo pedido abre outra */
const STALLED_MS = 60_000;
/** Vídeo original chegando e o conversor não entrega nada neste tempo: esta câmera volta a converter direto */
const LIVE_FAIL_MS = 10_000;
/** A última foto só aparece enquanto o vídeo abre se for recente */
const LAST_SHOT_MS = 10 * 60_000;

type Row = { id: string; name: string; url: string; username: string | null; password: string | null; transport: string; onvifPort: number | null; gestureZone: string | null };

/** O que quem chama precisa da sessão: só a foto, o vídeo ao vivo (HLS) ou os quadros de gestos */
type Need = 'snap' | 'hls' | 'gesture';
/** Saídas opcionais do ffmpeg (a foto é sempre gerada) */
interface Outputs {
  hls: boolean;
  gesture: boolean;
}

/** Conversor do vídeo ao vivo (H.264/HLS), alimentado pela memória do repasse: não abre outra conexão na câmera */
interface Live {
  proc: ChildProcess;
  dir: string;
  exited: boolean;
  stop: () => void;
}

interface Session {
  /** Vídeo original na memória (ausente quando a câmera usa a conversão direta) */
  relay?: TsRelay;
  live?: Live;
  liveSeq: number;
  /** O repasse não serve para esta câmera: abrir de novo sem ele */
  retryDirect?: boolean;
  /** Fechada por ter parado de mandar imagem */
  stalled?: boolean;
  /** Falhou por recusar o protocolo: abrir de novo já com o outro */
  retryOther?: boolean;
  /** Tempo sem uso até desligar */
  idleMs: number;
  proc: ChildProcess;
  dir: string;
  /** Último uso de qualquer saída */
  lastUsed: number;
  /** Saídas ligadas neste ffmpeg e quando cada uma foi usada por último */
  out: Outputs;
  hlsUsed: number;
  gestureUsed: number;
  /** Encerrada de propósito para reabrir com outras saídas (não conta como falha) */
  replaced: boolean;
  closed: Promise<void>;
  stderr: string[];
  exited: boolean;
}

const has = (s: Session, need: Need) => need === 'snap' || s.out[need];

function touch(s: Session, need: Need) {
  const now = Date.now();
  s.lastUsed = now;
  if (need === 'hls') s.hlsUsed = now;
  if (need === 'gesture') s.gestureUsed = now;
}

/** Monta a URL com usuário/senha codificados (a senha pode ter *, @, # …). */
export function withCredentials(url: string, username?: string | null, password?: string | null) {
  if (!username) return url;
  const u = new URL(url);
  u.username = encodeURIComponent(username);
  u.password = password ? encodeURIComponent(password) : '';
  return u.toString();
}

/** Valida o endereço: só rtsp/rtsps, sem credenciais embutidas (vão nos campos próprios). */
export function parseRtspUrl(raw: string): { url: string; username?: string; password?: string } {
  // Câmera Smart Life pela nuvem Tuya: tuya://<id do aparelho> (o endereço RTSP é pedido na hora)
  const tuya = raw.trim().match(/^tuya:\/\/([a-z0-9]{10,40})\/?$/i);
  if (tuya) return { url: `tuya://${tuya[1]}` };
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw badRequest('Endereço inválido. Exemplo: rtsp://192.168.15.112:554/onvif1');
  }
  if (u.protocol !== 'rtsp:' && u.protocol !== 'rtsps:') throw badRequest('O endereço deve começar com rtsp:// (ou tuya:// para câmeras Smart Life)');
  if (!u.hostname) throw badRequest('Falta o IP da câmera no endereço.');
  const username = u.username ? decodeURIComponent(u.username) : undefined;
  const password = u.password ? decodeURIComponent(u.password) : undefined;
  u.username = '';
  u.password = '';
  return { url: u.toString(), username, password };
}

/** Converte argumentos de entrada (substituível nos testes por uma fonte sintética). */
export type InputArgs = (url: string, transport: 'udp' | 'tcp') => string[];

const rtspInput: InputArgs = (url, transport) => [
  '-rtsp_transport',
  transport,
  '-timeout',
  url.startsWith('rtsp://127.0.0.1') ? '30000000' : '10000000', // sem dados por 10 s (30 s no go2rtc local) = erro (µs)
  '-use_wallclock_as_timestamps',
  '1',
  '-fflags',
  '+genpts+discardcorrupt',
  '-protocol_whitelist',
  'rtsp,rtsps,rtp,srtp,udp,tcp,tls',
  '-i',
  url,
];

/** Vídeo HLS (https://…m3u8), como a nuvem Tuya entrega para alguns modelos */
const httpInput: InputArgs = (url) => [
  '-rw_timeout', '15000000',
  '-use_wallclock_as_timestamps', '1',
  '-fflags', '+genpts+discardcorrupt',
  '-protocol_whitelist', 'file,http,https,tcp,tls,crypto,hls',
  '-i', url,
];

type TuyaKind = 'webrtc' | 'rtsp' | 'hls';
interface Source {
  url: string;
  tcp: boolean;
  /** Câmera Smart Life pela nuvem Tuya: aparelho e formato usado nesta abertura */
  tuya?: { id: string; kind: TuyaKind };
}

/**
 * Câmeras lidas pela própria Luna, sem o Home Assistant (ex.: Yoosee H.265 por UDP, que o HA não processa).
 * Uma só conexão por câmera (as Yoosee aceitam poucas): um ffmpeg que grava a foto atual e repassa o vídeo
 * original para a memória (TsRelay). O vídeo H.264 (HLS, toca em iPhone/Android/Fire TV) é outro ffmpeg, que
 * lê dessa memória só enquanto alguém assiste: abre rápido, sem reconectar. Se o repasse não servir para uma
 * câmera, ela volta à conversão direta (`noRelay`). Quadros de gestos só enquanto são analisados. Codificar H.264 é o que mais pesa na CPU, então quem só pede
 * fotos (painéis, a cada poucos segundos) não liga o vídeo. Ao pedir uma saída desligada, ou quando uma
 * saída fica 45 s sem uso, o ffmpeg reabre com as saídas certas; sem uso nenhum, desliga.
 */
export class DirectCamerasService {
  private sessions = new Map<string, Session>();
  private starting = new Map<string, Promise<Session>>();
  private sweeper: NodeJS.Timeout;

  constructor(
    private readonly db: Db,
    private readonly ffmpegSetting: string,
    private readonly inputArgs: InputArgs = rtspInput,
  ) {
    this.sweeper = setInterval(() => this.sweep(), 10_000);
    this.sweeper.unref();
  }

  /** Caminho do ffmpeg: FFMPEG_PATH, runtime/ffmpeg/ffmpeg (instalado pela Luna) ou o do sistema. */
  ffmpegPath(): string | null {
    if (this.ffmpegSetting) return existsSync(this.ffmpegSetting) ? this.ffmpegSetting : null;
    const local = resolve(PROJECT_ROOT, 'runtime', 'ffmpeg', 'ffmpeg');
    if (existsSync(local)) return local;
    for (const dir of (process.env.PATH ?? '').split(':')) if (dir && existsSync(join(dir, 'ffmpeg'))) return join(dir, 'ffmpeg');
    return null;
  }

  isDirect(entityId: string) {
    return entityId.startsWith(DIRECT_PREFIX);
  }

  /** Nuvem Tuya: devolve o endereço de vídeo atual de uma câmera Smart Life (ligado pelo app) */
  private tuyaStream: ((deviceId: string, kind: TuyaKind) => Promise<string>) | null = null;
  /** Formatos tentados, em ordem (WebRTC pelo go2rtc quando instalado; depois RTSP e HLS da nuvem) */
  private tuyaKinds: TuyaKind[] = ['rtsp', 'hls'];
  setTuyaStream(fn: (deviceId: string, kind: TuyaKind) => Promise<string>, kinds?: () => TuyaKind[], localError?: () => string | null) {
    this.tuyaStream = fn;
    if (kinds) this.kindsFn = kinds;
    if (localError) this.localError = localError;
  }
  /** Motivo do go2rtc local quando o WebRTC falha */
  private localError: () => string | null = () => null;
  private kindsFn: () => TuyaKind[] = () => this.tuyaKinds;
  /** Formato que funcionou por último em cada aparelho Tuya (alguns só entregam HLS) */
  private tuyaKind = new Map<string, TuyaKind>();
  /** Câmera que recusou o protocolo salvo (erro 400 no SETUP): a próxima tentativa usa o outro */
  private transportTry = new Map<string, 'udp' | 'tcp'>();

  /** Protocolo desta abertura: o da nuvem é sempre TCP; senão o que está sendo testado ou o salvo */
  private transportOf(r: Row, src: Source): 'udp' | 'tcp' {
    if (src.tcp) return 'tcp';
    return this.transportTry.get(r.id) ?? (r.transport === 'tcp' ? 'tcp' : 'udp');
  }

  /** O outro protocolo funcionou: passa a ser o salvo da câmera */
  private async keepTransport(r: Row, t: 'udp' | 'tcp') {
    this.transportTry.delete(r.id);
    if ((r.transport === 'tcp' ? 'tcp' : 'udp') === t) return;
    await this.db.directCamera.update({ where: { id: r.id }, data: { transport: t } }).catch(() => undefined);
    r.transport = t;
    console.warn(`[câmera] ${r.name}: a câmera só aceitou ${t.toUpperCase()}; passei a usar ${t.toUpperCase()}`);
  }

  /** Endereço que o ffmpeg abre: RTSP com usuário/senha, ou o pedido na hora à nuvem Tuya */
  private async sourceUrl(url: string, username?: string | null, password?: string | null, kind?: TuyaKind): Promise<Source> {
    const tuya = url.match(/^tuya:\/\/([a-z0-9]+)$/i);
    if (!tuya) return { url: withCredentials(url, username, password), tcp: false };
    if (!this.tuyaStream) throw new AppError(503, 'Nuvem Tuya não configurada no servidor.', 'no_tuya');
    const id = tuya[1]!;
    const k = kind ?? this.tuyaKind.get(id) ?? this.kindsFn()[0] ?? 'rtsp';
    try {
      return { url: await this.tuyaStream(id, k), tcp: true, tuya: { id, kind: k } };
    } catch (e) {
      throw new AppError(502, e instanceof Error ? e.message : 'A nuvem Tuya não respondeu.', 'tuya_error');
    }
  }

  /** Argumentos de entrada do ffmpeg conforme o endereço (RTSP ou HLS) */
  private input(url: string, transport: 'udp' | 'tcp') {
    return /^https?:/i.test(url) && this.inputArgs === rtspInput ? httpInput(url, transport) : this.inputArgs(url, transport);
  }

  private async row(entityId: string): Promise<Row> {
    const id = entityId.slice(DIRECT_PREFIX.length);
    const r = /^[a-z0-9]+$/.test(id) ? await this.db.directCamera.findUnique({ where: { id } }) : null;
    if (!r) throw notFound('Câmera não encontrada.');
    return r;
  }

  private info(r: Row): DirectCameraInfo {
    return { id: r.id, entityId: DIRECT_PREFIX + r.id, name: r.name, url: r.url, username: r.username, hasPassword: !!r.password, transport: r.transport === 'tcp' ? 'tcp' : 'udp', onvifPort: r.onvifPort, gestureZone: parseZone(r.gestureZone) };
  }

  async listInfo(): Promise<DirectCameraInfo[]> {
    return (await this.db.directCamera.findMany({ orderBy: { name: 'asc' } })).map((r) => this.info(r));
  }

  async list(): Promise<CameraDto[]> {
    const ff = !!this.ffmpegPath();
    return (await this.db.directCamera.findMany({ orderBy: { name: 'asc' } })).map((r) => ({
      entityId: DIRECT_PREFIX + r.id,
      name: r.name,
      state: this.sessions.has(DIRECT_PREFIX + r.id) ? 'streaming' : 'idle',
      available: ff,
      stream: ff,
      ptz: !!r.onvifPort,
      // câmera Smart Life pela nuvem Tuya (sem controle de movimento pela Luna)
      platform: r.url.startsWith('tuya://') ? 'tuya' : 'luna',
    }));
  }

  async create(input: DirectCameraInput): Promise<DirectCameraInfo> {
    const p = parseRtspUrl(input.url);
    const r = await this.db.directCamera.create({
      data: { name: input.name.trim(), url: p.url, username: input.username || p.username || null, password: input.password || p.password || null, transport: input.transport },
    });
    return this.info(r);
  }

  /** Senha vazia/ausente = mantém a atual. */
  async update(id: string, input: Partial<DirectCameraInput>): Promise<DirectCameraInfo> {
    const cur = await this.row(DIRECT_PREFIX + id);
    const data: Partial<Row> = {};
    if (input.name !== undefined) data.name = input.name.trim();
    if (input.url !== undefined) {
      const p = parseRtspUrl(input.url);
      data.url = p.url;
      if (p.username) data.username = p.username;
      if (p.password) data.password = p.password;
    }
    if (input.username !== undefined) data.username = input.username || null;
    if (input.password) data.password = input.password;
    if (input.transport) data.transport = input.transport;
    const r = await this.db.directCamera.update({ where: { id: cur.id }, data });
    this.onvif.delete(DIRECT_PREFIX + id);
    this.down.delete(DIRECT_PREFIX + id);
    await this.stop(DIRECT_PREFIX + id); // reabre com a nova configuração
    return this.info(r);
  }

  async remove(id: string) {
    await this.row(DIRECT_PREFIX + id);
    await this.stop(DIRECT_PREFIX + id);
    await this.db.directCamera.delete({ where: { id } });
    return { ok: true };
  }

  /** Testa a conexão: pega um quadro em até 20 s e devolve a resolução (ou o erro do ffmpeg). */
  async test(input: { url: string; username?: string | null; password?: string | null; transport: 'udp' | 'tcp'; id?: string }) {
    const ff = this.ffmpegPath();
    if (!ff) return { ok: false, detail: 'ffmpeg não está instalado no servidor. Rode: sudo bash scripts/ffmpeg-setup.sh', ms: 0 };
    const p = parseRtspUrl(input.url);
    let password = input.password || p.password || null;
    if (!password && input.id) password = (await this.row(DIRECT_PREFIX + input.id)).password;
    // Câmera Smart Life (nuvem Tuya): tenta RTSP e, se não vier imagem, HLS — e lembra o que funcionou
    const tuyaId = p.url.match(/^tuya:\/\/([a-z0-9]+)$/i)?.[1];
    const kinds: (TuyaKind | undefined)[] = tuyaId ? [...new Set([...(this.tuyaKind.has(tuyaId) ? [this.tuyaKind.get(tuyaId)!] : []), ...this.kindsFn()])] : [undefined];
    const fails: string[] = [];
    for (const kind of kinds) {
      let src: Source;
      try {
        src = await this.sourceUrl(p.url, input.username || p.username, password, kind);
      } catch (e) {
        return { ok: false, detail: e instanceof Error ? e.message : String(e), ms: 0 };
      }
      const r = await this.probe(ff, src.url, src.tcp ? 'tcp' : input.transport);
      if (r.ok) {
        if (src.tuya) this.tuyaKind.set(src.tuya.id, src.tuya.kind);
        return src.tuya ? { ...r, detail: `${r.detail} · nuvem Tuya (${src.tuya.kind.toUpperCase()})` } : r;
      }
      if (!src.tuya) return r;
      const why = src.tuya.kind === 'webrtc' ? this.localError() : null;
      fails.push(`${src.tuya.kind.toUpperCase()}: ${why ? `go2rtc: ${why}` : r.detail}`);
    }
    return { ok: false, detail: `nuvem Tuya sem imagem — ${fails.join(' · ')}`, ms: 0 };
  }

  /** Tenta pegar um quadro em até 20 s (ou devolve o erro do ffmpeg). */
  private probe(ff: string, url: string, transport: 'udp' | 'tcp') {
    const started = Date.now();
    return new Promise<{ ok: boolean; detail: string; ms: number }>((done) => {
      const proc = spawn(ff, ['-hide_banner', '-nostdin', '-loglevel', 'info', ...this.input(url, transport), '-map', '0:v:0', '-frames:v', '1', '-f', 'null', '-'], { stdio: ['ignore', 'ignore', 'pipe'] });
      let err = '';
      proc.stderr!.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-6000)));
      // WebRTC pelo go2rtc local leva mais para conectar na nuvem
      const timer = setTimeout(() => proc.kill('SIGKILL'), url.startsWith('rtsp://127.0.0.1') ? 40_000 : 20_000);
      proc.on('close', (code) => {
        clearTimeout(timer);
        const ms = Date.now() - started;
        if (code === 0) {
          const s = summarizeVideo(err);
          if (s) return done({ ok: true, detail: s, ms });
        }
        if (/tuya|m3u8|127\.0\.0\.1/i.test(url)) console.warn(`[câmera Tuya] sem imagem (${/^https?:/.test(url) ? 'HLS' : 'RTSP'}): ${redact(err).split('\n').filter((l) => l.trim()).slice(-4).join(' | ')}`);
        done({ ok: false, detail: explain(err, code), ms });
      });
    });
  }

  /* ---------------- movimento (ONVIF direto) ---------------- */

  private onvif = new Map<string, OnvifClient>();
  private autoStop = new Map<string, NodeJS.Timeout>();

  private client(r: Row, port: number) {
    const host = new URL(r.url).hostname.replace(/^\[|\]$/g, '');
    return new OnvifClient({ host, port, username: r.username, password: r.password });
  }

  /**
   * Procura a porta ONVIF (5000 nas Yoosee) e confirma que o movimento responde.
   * Ao achar, salva — a câmera passa a mostrar os controles de girar/inclinar.
   */
  async detectOnvif(id: string, preferred?: number) {
    const r = await this.row(DIRECT_PREFIX + id);
    if (r.url.startsWith('tuya://')) throw badRequest('Câmeras Smart Life pela nuvem Tuya não têm controle de movimento pela Luna.');
    const ports = [...new Set([preferred, r.onvifPort, ...ONVIF_PORTS].filter((p): p is number => !!p))];
    const tried: string[] = [];
    for (const port of ports) {
      try {
        await this.client(r, port).resolve();
        await this.db.directCamera.update({ where: { id }, data: { onvifPort: port } });
        this.onvif.delete(DIRECT_PREFIX + id);
        return { ok: true, port, detail: `movimento ativado (ONVIF na porta ${port})` };
      } catch (err) {
        const msg = err instanceof OnvifError ? err.message : (err as Error).message;
        // Porta certa mas recusou login/PTZ: não adianta tentar as outras
        if (/senha|PTZ|perfil/.test(msg)) return { ok: false, port, detail: `porta ${port}: ${msg}` };
        tried.push(`${port}: ${msg}`);
      }
    }
    return { ok: false, port: null, detail: `ONVIF não encontrado na câmera (portas testadas — ${tried.join(' · ')}). Ative “ONVIF” ou “NVR” no app da câmera e tente de novo.` };
  }

  async disableOnvif(id: string) {
    await this.row(DIRECT_PREFIX + id);
    await this.db.directCamera.update({ where: { id }, data: { onvifPort: null } });
    this.onvif.delete(DIRECT_PREFIX + id);
    return { ok: true };
  }

  async ptz(entityId: string, action: PtzAction) {
    const r = await this.row(entityId);
    if (!r.onvifPort) throw badRequest(`${r.name} ainda não tem o movimento ativado (Ajustes › Câmeras diretas › Ativar movimento).`);
    let c = this.onvif.get(entityId);
    if (!c) {
      c = this.client(r, r.onvifPort);
      this.onvif.set(entityId, c);
    }
    clearTimeout(this.autoStop.get(entityId));
    try {
      await c.move(action);
    } catch (err) {
      this.onvif.delete(entityId); // redescobre na próxima (a câmera pode ter reiniciado)
      throw new AppError(502, `Não consegui mover ${r.name}: ${(err as Error).message}`, 'ptz_error');
    }
    // Segurança: se o “soltar” se perder (rede/celular), para sozinho
    if (action !== 'stop') this.autoStop.set(entityId, setTimeout(() => void c!.move('stop').catch(() => undefined), 2500).unref());
    return { ok: true };
  }

  /* ---------------- sessões de vídeo ---------------- */

  /** Sessão com a saída pedida ligada (abre, ou reabre somando a saída às que já estão em uso). */
  private async ensure(entityId: string, need: Need): Promise<Session> {
    for (;;) {
      const pending = this.starting.get(entityId);
      if (pending) {
        await pending.catch(() => undefined);
        continue;
      }
      const cur = this.sessions.get(entityId);
      const live = cur && !cur.exited ? cur : undefined;
      // Vídeo com a câmera já conectada: só liga o conversor
      if (live?.relay && need === 'hls' && (!live.live || live.live.exited)) this.startLive(entityId, live);
      if (live && has(live, need)) {
        touch(live, need);
        return live;
      }
      const s = await this.reopen(entityId, {
        hls: need === 'hls' || !!live?.out.hls,
        gesture: need === 'gesture' || !!live?.out.gesture,
      });
      touch(s, need);
      return s;
    }
  }

  /** Encerra o ffmpeg atual da câmera (se houver) e abre outro com estas saídas. */
  private reopen(entityId: string, out: Outputs): Promise<Session> {
    const old = this.sessions.get(entityId);
    const p = (async () => {
      if (old) {
        await this.keepShot(entityId, old);
        old.replaced = true;
        await this.stop(entityId);
        await old.closed;
      }
      return this.start(entityId, out);
    })().finally(() => this.starting.delete(entityId));
    this.starting.set(entityId, p);
    return p;
  }

  /** Entrada do ffmpeg para gravar esta câmera (o endereço é pedido de novo a cada início: o da nuvem Tuya expira) */
  async recordInput(entityId: string): Promise<string[]> {
    const r = await this.row(entityId);
    const src = await this.sourceUrl(r.url, r.username, r.password);
    return this.input(src.url, this.transportOf(r, src));
  }

  private async start(entityId: string, out: Outputs): Promise<Session> {
    const ff = this.ffmpegPath();
    if (!ff) throw new AppError(503, 'ffmpeg não está instalado no servidor. Rode: sudo bash scripts/ffmpeg-setup.sh', 'no_ffmpeg');
    const r = await this.row(entityId);
    const dir = await mkdtemp(join(tmpdir(), 'luna-cam-'));
    const src = await this.sourceUrl(r.url, r.username, r.password).catch(async (e) => {
      await rm(dir, { recursive: true, force: true });
      throw e;
    });
    const url = src.url;
    const scale = "scale=w='min(960,iw)':h=-2";
    // Só fotos: decodifica apenas os quadros-chave (um a cada poucos segundos). A nuvem Tuya pode demorar a mandá-los.
    const relay = this.noRelay.has(entityId) ? undefined : new TsRelay();
    const direct = out.hls && !relay;
    const keyOnly = !direct && !out.gesture && !src.tuya;
    const args = [
      '-hide_banner',
      '-nostdin',
      '-loglevel',
      'error',
      // Uma linha só nos filtros: em algumas câmeras HEVC as paralelas disparam e ocupam metade do processador
      '-filter_threads', '1',
      ...(keyOnly ? ['-skip_frame', 'nokey'] : []),
      ...this.input(url, this.transportOf(r, src)),
      // Vídeo H.264 leve (toca em tudo); 10 quadros/s, largura até 960 px — só enquanto alguém assiste
      ...(direct ? hlsOutput(dir) : []),
      // Vídeo original, sem recodificar (quase não pesa), para a memória da Luna
      ...(relay
        ? ['-map', '0:v:0', '-an', '-c:v', 'copy', '-f', 'mpegts', '-mpegts_flags', '+pat_pmt_at_frames', '-flush_packets', '1', '-muxdelay', '0', '-muxpreload', '0', 'pipe:1']
        : []),
      // Foto atual: 1 por segundo, ou a cada quadro-chave
      '-map', '0:v:0', ...(keyOnly ? ['-vf', scale, '-fps_mode', 'passthrough'] : ['-vf', `fps=1,${scale}`]), '-q:v', '6', '-f', 'image2', '-update', '1', join(dir, 'latest.jpg'),
      // Quadros para gestos: 4 por segundo, só a área escolhida, até 1280 px (a mão fica maior) — só enquanto analisados
      ...(out.gesture
        ? ['-map', '0:v:0', '-vf', `fps=4,${zoneCrop(parseZone(r.gestureZone))}scale='min(1280,iw)':-2`, '-q:v', '5', '-f', 'image2', '-update', '1', join(dir, 'gesture.jpg')]
        : []),
    ];
    const proc = spawn(ff, args, { stdio: ['ignore', relay ? 'pipe' : 'ignore', 'pipe'] });
    if (relay) proc.stdout!.on('data', (d: Buffer) => relay.push(d));
    let closed!: () => void;
    const now = Date.now();
    const s: Session = {
      idleMs: src.tuya ? IDLE_TUYA_MS : IDLE_MS,
      proc,
      dir,
      relay,
      liveSeq: 0,
      lastUsed: now,
      out,
      hlsUsed: now,
      gestureUsed: now,
      replaced: false,
      closed: new Promise((r) => (closed = r)),
      stderr: [],
      exited: false,
    };
    proc.stderr!.on('data', (d: Buffer) => {
      s.stderr.push(...d.toString().split('\n').filter(Boolean));
      if (s.stderr.length > 30) s.stderr.splice(0, s.stderr.length - 30);
    });
    proc.on('close', () => {
      s.exited = true;
      s.live?.stop();
      if (this.sessions.get(entityId) === s) this.sessions.delete(entityId);
      // Nuvem Tuya sem nenhuma imagem neste formato: a próxima tentativa (automática) usa o outro
      const gotImage = existsSync(join(dir, 'latest.jpg'));
      if (relay && !gotImage && !s.replaced && RELAY_REFUSED.test(s.stderr.join('\n'))) {
        this.noRelay.add(entityId);
        s.retryDirect = true;
      } else if (!src.tuya && !s.replaced) {
        const t = this.transportOf(r, src);
        if (gotImage) {
          if (this.transportTry.has(r.id)) void this.keepTransport(r, t);
        } else if (TRANSPORT_REFUSED.test(s.stderr.join('\n'))) {
          // A câmera recusou o protocolo (ex.: Yoosee só aceita UDP): a próxima tentativa usa o outro
          const other = t === 'tcp' ? 'udp' : 'tcp';
          this.transportTry.set(r.id, other);
          s.retryOther = true;
          console.warn(`[câmera] ${r.name}: recusou ${t.toUpperCase()} (${redact(s.stderr.slice(-2).join(' | '))}); próxima tentativa em ${other.toUpperCase()}`);
        }
      }
      if (src.tuya && !s.replaced && !s.retryDirect && (!gotImage || s.stalled)) {
        const list = this.kindsFn();
        const next = list[(list.indexOf(src.tuya.kind) + 1) % list.length] ?? src.tuya.kind;
        this.tuyaKind.set(src.tuya.id, next);
        console.warn(`[câmera Tuya] ${src.tuya.kind.toUpperCase()} sem imagem; próxima tentativa em ${next.toUpperCase()}: ${redact(s.stderr.slice(-4).join(' | '))}`);
      }
      void rm(dir, { recursive: true, force: true });
      closed();
    });
    proc.on('error', (e) => {
      s.stderr.push(e.message);
      // ffmpeg não chegou a abrir: não haverá 'close'
      if (proc.pid === undefined) {
        s.exited = true;
        if (this.sessions.get(entityId) === s) this.sessions.delete(entityId);
        closed();
      }
    });
    this.sessions.set(entityId, s);
    if (relay && out.hls) this.startLive(entityId, s);
    return s;
  }

  /** Câmeras em que o repasse não funcionou (formato que não cabe em MPEG-TS): convertem direto da conexão */
  private noRelay = new Set<string>();

  /** Liga o conversor do vídeo ao vivo, começando pelos últimos segundos já na memória. */
  private startLive(entityId: string, s: Session) {
    const ff = this.ffmpegPath();
    if (!ff || !s.relay) return;
    s.live?.stop();
    const dir = join(s.dir, `live${++s.liveSeq}`);
    mkdirSync(dir);
    const proc = spawn(
      ff,
      ['-hide_banner', '-loglevel', 'error', '-filter_threads', '1', '-analyzeduration', '500000', '-fflags', '+genpts+discardcorrupt', '-f', 'mpegts', '-i', 'pipe:0', ...hlsOutput(dir)],
      { stdio: ['pipe', 'ignore', 'pipe'] },
    );
    let err = '';
    proc.stderr!.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-1000)));
    proc.stdin!.on('error', () => undefined); // conversor fechou no meio de uma escrita
    let stopped = false;
    const live: Live = {
      proc,
      dir,
      exited: false,
      stop: () => {
        if (stopped) return;
        stopped = true;
        detach();
        proc.stdin!.destroy();
        proc.kill('SIGKILL'); // só lê da memória: não há conexão com a câmera para encerrar
      },
    };
    const detach = s.relay.attach(proc.stdin!, () => live.stop());
    const ended = () => {
      if (live.exited) return;
      live.exited = true;
      detach();
      if (!stopped) console.warn(`[câmera] conversor do vídeo de ${entityId} parou: ${redact(err).trim().split('\n').slice(-2).join(' | ')}`);
      void rm(dir, { recursive: true, force: true }).catch(() => undefined);
    };
    proc.on('close', ended);
    proc.on('error', ended);
    s.live = live;
    s.out.hls = true;
  }

  /** O conversor não entregou vídeo: esta câmera passa a converter direto da conexão, como antes. */
  private useDirect(entityId: string, s: Session) {
    if (s.retryDirect) return;
    s.retryDirect = true;
    this.noRelay.add(entityId);
    console.warn(`[câmera] ${entityId}: o vídeo pela memória não abriu; convertendo direto da câmera`);
    if (this.sessions.get(entityId) === s && !this.starting.has(entityId)) void this.reopen(entityId, { ...s.out, hls: true }).catch(() => undefined);
  }

  /** Última foto de cada câmera, para mostrar na hora enquanto o vídeo abre */
  private shots = new Map<string, { at: number; body: Buffer }>();

  private async keepShot(entityId: string, s: Session) {
    const file = join(s.dir, 'latest.jpg');
    const [st, body] = await Promise.all([stat(file).catch(() => null), readFile(file).catch(() => null)]);
    if (st && body && isWholeJpeg(body)) this.shots.set(entityId, { at: st.mtimeMs, body });
  }

  /** A foto mais recente já guardada, sem conectar nem esperar a câmera (404 se não houver uma recente). */
  async lastSnapshot(entityId: string): Promise<Response> {
    const s = this.sessions.get(entityId);
    if (s) await this.keepShot(entityId, s);
    const shot = this.shots.get(entityId);
    if (!shot || Date.now() - shot.at > LAST_SHOT_MS) throw new AppError(404, 'Ainda não há foto recente desta câmera.', 'no_last_shot');
    return new Response(shot.body, { status: 200, headers: { 'content-type': 'image/jpeg' } });
  }

  /** Espera um arquivo da sessão aparecer (ou o ffmpeg falhar). */
  private async waitFile(entityId: string, s: Session, name: string, ms: number): Promise<string> {
    const relayed = name === 'index.m3u8' && !!s.relay;
    const file = join((relayed && s.live?.dir) || s.dir, name);
    const live = s.live;
    const opened = Date.now();
    const until = Date.now() + ms;
    while (Date.now() < until) {
      if (s.exited) throw new AppError(502, `A Luna não conseguiu ler a câmera: ${explain(s.stderr.join('\n'), 1)}`, 'camera_error');
      if (existsSync(file)) {
        const st = await stat(file).catch(() => null);
        if (st && st.size > 0) return file;
      }
      // A câmera está mandando imagem (vídeo no repasse ou, sem ele, já saiu foto)
      const since = relayed ? (s.relay!.firstDataAt ?? statSync(join(s.dir, 'latest.jpg'), { throwIfNoEntry: false })?.birthtimeMs ?? null) : null;
      if (since !== null) {
        const fed = Date.now() - Math.max(opened, since);
        if (!live || live.exited || fed > LIVE_FAIL_MS) {
          this.useDirect(entityId, s);
          throw new AppError(502, 'O vídeo desta câmera não abriu.', 'camera_error');
        }
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    // Sem nada em tempo hábil: encerra para tentar do zero na próxima vez
    if (this.sessions.get(entityId) === s) await this.stop(entityId);
    throw new AppError(504, 'A câmera não enviou imagem a tempo. Confira o endereço, a senha e o protocolo (UDP/TCP) em Ajustes › Câmeras diretas.', 'camera_timeout');
  }

  /** Espera o arquivo da saída pedida; se a sessão foi reaberta com outras saídas no meio, tenta na nova. */
  private async sessionFile(entityId: string, need: Need, name: string, ms: number): Promise<string> {
    let refused = 0;
    for (let attempt = 0; ; attempt++) {
      const s = await this.ensure(entityId, need);
      try {
        const file = await this.waitFile(entityId, s, name, ms);
        // Veio imagem com o outro protocolo: ele passa a ser o salvo da câmera
        const tried = this.transportTry.get(entityId.slice(DIRECT_PREFIX.length));
        if (tried) await this.keepTransport(await this.row(entityId), tried);
        return file;
      } catch (e) {
        if (s.retryOther) refused++;
        if (refused >= 2) {
          // Recusou UDP e TCP: não é o protocolo. Volta ao salvo e explica o que costuma ser
          this.transportTry.delete(entityId.slice(DIRECT_PREFIX.length));
          throw new AppError(502, 'A câmera recusou por UDP e por TCP (erro 400): não é o protocolo. Na Yoosee costuma ser a senha (trocada no app Yoosee ou depois de resetar a câmera) — confira em Ajustes › Câmeras diretas. Se a senha estiver certa, desligue a câmera da tomada por 10 s.', 'camera_refused');
        }
        if ((s.replaced || s.retryOther || s.retryDirect) && attempt < 3) continue;
        throw e;
      }
    }
  }

  /** Câmeras que não respondem: depois de algumas falhas, as fotos só tentam de novo de tempos em tempos */
  private down = new Map<string, { fails: number; until: number; error: unknown }>();

  async snapshot(entityId: string): Promise<Response> {
    const down = this.down.get(entityId);
    if (down && Date.now() < down.until) throw down.error;
    let body: Buffer;
    try {
      body = await readFile(await this.sessionFile(entityId, 'snap', 'latest.jpg', 25_000));
      this.down.delete(entityId);
    } catch (error) {
      const fails = (down?.fails ?? 0) + 1;
      this.down.set(entityId, { fails, until: fails >= DOWN_AFTER ? Date.now() + DOWN_MS : 0, error });
      throw error;
    }
    return new Response(body, { status: 200, headers: { 'content-type': 'image/jpeg' } });
  }

  /**
   * Uma foto atual para os vigias (garagem), sem ligar o vídeo: se alguém já está assistindo,
   * usa a foto da sessão; senão, pega um único quadro da câmera e desconecta.
   */
  async frameJpeg(entityId: string): Promise<Buffer> {
    const s = this.sessions.get(entityId);
    if (s && !s.exited) {
      const file = join(s.dir, 'latest.jpg');
      const st = await stat(file).catch(() => null);
      if (st && st.size > 0 && Date.now() - st.mtimeMs < 8000) return readFile(file);
    }
    const ff = this.ffmpegPath();
    if (!ff) throw new AppError(503, 'ffmpeg não está instalado no servidor.', 'no_ffmpeg');
    const r = await this.row(entityId);
    const src = await this.sourceUrl(r.url, r.username, r.password);
    const t = this.transportOf(r, src);
    try {
      return await this.grabFrame(ff, src.url, t);
    } catch (e) {
      // Recusou o protocolo: tenta o outro uma vez e, se der imagem, passa a usar ele
      if (!(e instanceof FrameError)) throw e;
      if (src.tcp || !TRANSPORT_REFUSED.test(e.stderr)) throw e.toAppError();
      const other = t === 'tcp' ? 'udp' : 'tcp';
      const buf = await this.grabFrame(ff, src.url, other).catch((e2) => {
        throw e2 instanceof FrameError ? e2.toAppError() : e2;
      });
      await this.keepTransport(r, other);
      return buf;
    }
  }

  /** Um quadro JPEG da câmera (até 20 s) */
  private grabFrame(ff: string, url: string, transport: 'udp' | 'tcp') {
    return new Promise<Buffer>((done, fail) => {
      const proc = spawn(ff, ['-hide_banner', '-nostdin', '-loglevel', 'error', ...this.input(url, transport), '-map', '0:v:0', '-frames:v', '1', '-q:v', '4', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1'], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const chunks: Buffer[] = [];
      let err = '';
      proc.stdout!.on('data', (d: Buffer) => chunks.push(d));
      proc.stderr!.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-2000)));
      const timer = setTimeout(() => proc.kill('SIGKILL'), 20_000);
      proc.on('close', () => {
        clearTimeout(timer);
        const buf = Buffer.concat(chunks);
        if (buf.length > 500) done(buf);
        else fail(new FrameError(err));
      });
    });
  }

  /** Quadro atual para análise de gestos (área recortada). */
  async gestureFrame(entityId: string): Promise<Response> {
    const file = await this.sessionFile(entityId, 'gesture', 'gesture.jpg', 25_000);
    return new Response(await readFile(file), { status: 200, headers: { 'content-type': 'image/jpeg', 'cache-control': 'no-store' } });
  }

  /** Define (ou limpa) a área analisada para gestos; reinicia o vídeo para aplicar. */
  async setZone(id: string, zone: Zone | null) {
    await this.row(DIRECT_PREFIX + id);
    const z = zone ? parseZone(JSON.stringify(zone)) : null;
    if (zone && !z) throw badRequest('Área inválida.');
    await this.db.directCamera.update({ where: { id }, data: { gestureZone: z ? JSON.stringify(z) : null } });
    await this.stop(DIRECT_PREFIX + id);
    return { ok: true, gestureZone: z };
  }

  async startStream(entityId: string): Promise<{ url: string; token: string }> {
    await this.sessionFile(entityId, 'hls', 'index.m3u8', 30_000);
    this.down.delete(entityId); // abrir o vídeo sempre tenta; se deu certo, as fotos voltam já
    return { url: 'index.m3u8', token: entityId };
  }

  /** Arquivo do HLS da sessão (playlist ou segmento). */
  async hlsFile(entityId: string, path: string): Promise<Response> {
    const s = this.sessions.get(entityId);
    if (!s || s.exited || !s.out.hls || !SEGMENT_RE.test(path)) throw new AppError(404, 'Sessão de vídeo expirada.', 'hls_expired');
    touch(s, 'hls');
    const body = await readFile(join(s.live?.dir ?? s.dir, path)).catch(() => null);
    if (!body) throw new AppError(404, 'Trecho de vídeo indisponível.', 'hls_missing');
    return new Response(body, { status: 200, headers: { 'content-type': path.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t' } });
  }

  async diagnose(entityId: string) {
    const r = await this.row(entityId);
    const steps: { step: string; ok: boolean; detail: string; ms?: number }[] = [];
    const ff = this.ffmpegPath();
    steps.push({ step: 'Conversor de vídeo (ffmpeg)', ok: !!ff, detail: ff ? 'instalado' : 'não instalado — rode: sudo bash scripts/ffmpeg-setup.sh' });
    if (!ff) return { camera: r.name, steps };
    // Fecha a conexão da própria Luna antes de testar: as Yoosee aceitam poucas e recusam a sobra com 400
    await this.stop(entityId);
    await new Promise((res) => setTimeout(res, 1500));
    const host = r.url.startsWith('tuya://') ? null : new URL(r.url).hostname;
    if (host) {
      const others = await otherConnections(host);
      steps.push({
        step: 'Outras conexões da Luna com a câmera',
        ok: others === 0,
        detail: others === 0 ? 'nenhuma' : `${others} aberta(s) (ex.: gravação contínua) — a câmera pode recusar a próxima`,
      });
    }
    const saved = r.transport === 'tcp' ? 'tcp' : 'udp';
    for (const t of host ? ([saved, saved === 'udp' ? 'tcp' : 'udp'] as const) : ([saved] as const)) {
      const res = await this.test({ url: r.url, username: r.username, password: r.password, transport: t });
      steps.push({ step: `Conexão direta com a câmera (${t.toUpperCase()}${t === saved ? ', salvo' : ''})`, ok: res.ok, detail: res.detail, ms: res.ms });
      if (res.ok && t !== saved) await this.keepTransport(r, t);
      if (res.ok) break;
    }
    return { camera: r.name, steps };
  }

  async stop(entityId: string) {
    const s = this.sessions.get(entityId);
    if (!s) return;
    this.sessions.delete(entityId);
    s.live?.stop();
    s.proc.kill('SIGTERM');
    setTimeout(() => !s.exited && s.proc.kill('SIGKILL'), 3000).unref();
  }

  private sweep() {
    const now = Date.now();
    for (const [id, s] of this.sessions) {
      if (this.starting.has(id)) continue;
      if (now - s.lastUsed > s.idleMs) {
        void this.stop(id);
        continue;
      }
      // Conectada, mas sem foto nova (ex.: endereço da nuvem Tuya que parou): fecha para abrir de novo
      const shot = statSync(join(s.dir, 'latest.jpg'), { throwIfNoEntry: false });
      if (shot && now - shot.mtimeMs > STALLED_MS) {
        console.warn(`[câmera] ${id}: sem imagem nova há ${Math.round((now - shot.mtimeMs) / 1000)} s; reabrindo`);
        s.stalled = true;
        void this.stop(id);
        continue;
      }
      // Ninguém assiste mais: desliga só o conversor, a câmera continua conectada
      if (s.relay && s.out.hls && now - s.hlsUsed > s.idleMs) {
        s.live?.stop();
        s.live = undefined;
        s.out.hls = false;
      }
      // Ainda em uso, mas alguma saída cara parou de ser pedida: reabre sem ela
      const out: Outputs = { hls: s.out.hls && now - s.hlsUsed <= s.idleMs, gesture: s.out.gesture && now - s.gestureUsed <= s.idleMs };
      if (out.hls !== s.out.hls || out.gesture !== s.out.gesture) void this.reopen(id, out).catch(() => undefined);
    }
  }

  /** Encerra tudo (desligamento do servidor). */
  async close() {
    clearInterval(this.sweeper);
    await Promise.all([...this.sessions.keys()].map((id) => this.stop(id)));
  }
}

/** Vídeo H.264 leve (toca em tudo): 10 quadros/s, largura até 960 px, em HLS */
const hlsOutput = (dir: string) => [
  '-map', '0:v:0', '-an',
  '-vf', "fps=10,scale=w='min(960,iw)':h=-2",
  '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p',
  // Trechos de 1 s. Não usar menores: com 0,5 s o ffmpeg escreve TARGETDURATION:0 e o iPhone recusa o vídeo
  '-g', '10', '-keyint_min', '10', '-sc_threshold', '0', '-b:v', '1200k', '-maxrate', '1600k', '-bufsize', '3200k',
  '-f', 'hls', '-hls_time', '1', '-hls_list_size', '6', '-hls_flags', 'delete_segments+omit_endlist+independent_segments+temp_file',
  '-hls_segment_filename', join(dir, 'seg%05d.ts'), join(dir, 'index.m3u8'),
];

const isWholeJpeg = (b: Buffer) => b.length > 500 && b[0] === 0xff && b[1] === 0xd8 && b[b.length - 2] === 0xff && b[b.length - 1] === 0xd9;

/** O formato do vídeo da câmera não pôde ser repassado em MPEG-TS */
const RELAY_REFUSED = /Could not write header|Error opening output|not currently supported in container/i;

/** Filtro de recorte do ffmpeg para a área de gestos (coordenadas pares, exigidas pelo codificador). */
function zoneCrop(z: Zone | null): string {
  if (!z) return '';
  const f = (v: number) => v.toFixed(4);
  return `crop=trunc(iw*${f(z.w)}/2)*2:trunc(ih*${f(z.h)}/2)*2:trunc(iw*${f(z.x)}):trunc(ih*${f(z.y)}),`;
}

/**
 * Resumo do vídeo a partir da saída do ffmpeg (“HEVC 1920x1080”). Cada câmera descreve o formato
 * de um jeito (ex.: “yuvj420p(pc, bt709)” tem vírgula dentro): busca codec e resolução separadamente.
 * Sem a linha “Video:”, um quadro recebido (frame= 1) já confirma a conexão.
 */
export function summarizeVideo(stderr: string): string | null {
  const line = stderr.split('\n').find((l) => /Stream #.*Video:/.test(l)) ?? '';
  const codec = line.match(/Video: (\w+)/)?.[1];
  const res = line.match(/\b(\d{2,5}x\d{2,5})\b/)?.[1];
  if (codec) return `vídeo ${codec.toUpperCase()}${res ? ` ${res}` : ''}`;
  return /frame=\s*[1-9]/.test(stderr) ? 'vídeo recebido' : null;
}

/**
 * A câmera recusou o pedido de vídeo pelo protocolo usado: “400 Bad Request” no SETUP (as Yoosee
 * respondem assim ao TCP, e sem o número do pedido: “CSeq 3 expected, 0 received”), 461 ou
 * “Nonmatching transport”.
 */
const TRANSPORT_REFUSED = /CSeq \d+ expected, 0 received|400 Bad Request|461 Unsupported transport|Nonmatching transport/i;

/** Quantos processos (ffmpeg da gravação, do vídeo…) estão com o endereço desta câmera abertos agora */
async function otherConnections(host: string): Promise<number> {
  const { readdir } = await import('node:fs/promises');
  let n = 0;
  for (const pid of await readdir('/proc').catch(() => [] as string[])) {
    if (!/^\d+$/.test(pid) || Number(pid) === process.pid) continue;
    const cmd = await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '');
    if (/ffmpeg/.test(cmd) && (cmd.includes(`@${host}:`) || cmd.includes(`//${host}:`) || cmd.includes(`@${host}/`) || cmd.includes(`//${host}/`))) n++;
  }
  return n;
}

/** Falha ao pegar um quadro (guarda a saída do ffmpeg para decidir se tenta o outro protocolo) */
class FrameError extends Error {
  constructor(readonly stderr: string) {
    super('sem imagem');
  }
  toAppError() {
    return new AppError(502, `Sem imagem da câmera: ${explain(this.stderr, 1)}`, 'camera_error');
  }
}

/** Traduz os erros mais comuns do ffmpeg para o usuário (sem expor a senha). */
/** Tira os endereços (que levam usuário/senha ou o token temporário da nuvem) das mensagens */
function redact(text: string) {
  return text.replace(/(rtsps?|https?):\/\/[^\s'"]+/g, '$1://…');
}

function explain(stderr: string, code: number | null): string {
  const e = redact(stderr);
  if (/401|Unauthorized/i.test(e)) return 'usuário ou senha da câmera incorretos (401).';
  if (TRANSPORT_REFUSED.test(stderr) && /rtsp:\/\/127\.0\.0\.1/.test(stderr)) return 'o go2rtc não conseguiu abrir a câmera pela nuvem Tuya (400); a Luna tenta outro formato na próxima vez.';
  if (TRANSPORT_REFUSED.test(e)) return 'a câmera recusou o pedido (400). Pode ser o protocolo (a Luna tenta UDP ↔ TCP sozinha) ou a senha: na Yoosee, depois de pedir a senha, ela responde 400 quando a senha não confere (ex.: trocada no app Yoosee).';
  if (/Nonmatching transport|Invalid data found/i.test(e)) return 'a câmera não aceitou este protocolo. Troque UDP ↔ TCP.';
  if (/Connection refused/i.test(e)) return 'a câmera recusou a conexão (porta errada ou muitas conexões abertas; reinicie a câmera).';
  if (/timed out|Operation timed out/i.test(e) || code === null) return 'a câmera não respondeu a tempo (IP, porta ou protocolo).';
  if (/404|Not Found/i.test(e)) return 'caminho não encontrado na câmera (ex.: /onvif1 ou /onvif2).';
  if (/No route to host|Network is unreachable/i.test(e)) return 'a câmera não está acessível na rede (confira o IP).';
  const last = e.split('\n').filter((l) => l.trim()).slice(-2).join(' · ');
  return last ? last.slice(0, 220) : `ffmpeg terminou com código ${code}`;
}
