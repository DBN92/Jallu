import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { createSocket, type Socket as UdpSocket } from 'node:dgram';
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { networkInterfaces } from 'node:os';
import { crc32 } from 'node:zlib';

export interface LocalTarget {
  deviceId: string;
  /** Código do liga/desliga na Tuya (ex.: switch_led, switch_1) */
  code: string;
}
interface Found {
  ip: string;
  version: string;
}

const UDP_KEY = createHash('md5').update('yGAdlopoPVldABfn').digest();
const PREFIX = 0x000055aa;
const SUFFIX = 0x0000aa55;
const PREFIX_35 = 0x00006699;
const SUFFIX_35 = 0x00009966;
/** Aparelho não respondeu: usa só a nuvem por este tempo, para não somar espera a cada toque */
const COOLDOWN_MS = 30_000;

const enc = (key: Buffer, data: Buffer, pad = true) => {
  const c = createCipheriv('aes-128-ecb', key, null).setAutoPadding(pad);
  return Buffer.concat([c.update(data), c.final()]);
};
const dec = (key: Buffer, data: Buffer) => {
  const c = createDecipheriv('aes-128-ecb', key, null);
  return Buffer.concat([c.update(data), c.final()]);
};
const hmac = (key: Buffer, data: Buffer) => createHmac('sha256', key).update(data).digest();

/** Quadro do protocolo Tuya: 3.3 termina em CRC32; 3.4, em HMAC-SHA256. */
export function frame(seq: number, cmd: number, payload: Buffer, hmacKey?: Buffer): Buffer {
  const head = Buffer.alloc(16);
  head.writeUInt32BE(PREFIX, 0);
  head.writeUInt32BE(seq, 4);
  head.writeUInt32BE(cmd, 8);
  head.writeUInt32BE(payload.length + (hmacKey ? 36 : 8), 12);
  const body = Buffer.concat([head, payload]);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(SUFFIX);
  if (hmacKey) return Buffer.concat([body, hmac(hmacKey, body), tail]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([body, crc, tail]);
}

/** Quadro do protocolo 3.5 (AES-GCM). Nas respostas, o texto começa com um código de 4 bytes. */
export function frame35(seq: number, cmd: number, plain: Buffer, key: Buffer): Buffer {
  const head = Buffer.alloc(18);
  head.writeUInt32BE(PREFIX_35, 0);
  head.writeUInt32BE(seq, 6);
  head.writeUInt32BE(cmd, 10);
  head.writeUInt32BE(12 + plain.length + 16, 14);
  const iv = randomBytes(12);
  const c = createCipheriv('aes-128-gcm', key, iv);
  c.setAAD(head.subarray(4));
  const body = Buffer.concat([c.update(plain), c.final()]);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(SUFFIX_35);
  return Buffer.concat([head, iv, body, c.getAuthTag(), tail]);
}

/** Abre um quadro 3.5 completo; lança erro se a chave não for a certa. */
export function open35(buf: Buffer, key: Buffer): Buffer {
  const len = buf.readUInt32BE(14);
  if (len < 28 || buf.length < 18 + len) throw new Error('quadro incompleto');
  const d = createDecipheriv('aes-128-gcm', key, buf.subarray(18, 30), { authTagLength: 16 });
  d.setAAD(buf.subarray(4, 18));
  d.setAuthTag(buf.subarray(18 + len - 16, 18 + len));
  return Buffer.concat([d.update(buf.subarray(30, 18 + len - 16)), d.final()]);
}

const POWER_CODES = 'switch_led|switch_\\d+|led_switch|switch';
/** Só lâmpadas, tomadas e interruptores (categorias da Tuya) — nada de aquecedor, câmera, caixa de areia… */
const CATEGORIES = new Set(['dj', 'dd', 'xdd', 'dc', 'fwd', 'cz', 'pc', 'kg', 'tgkg', 'tdq']);

export interface RegistryItem {
  platform: string;
  uniqueId: string;
  category: string | null;
  /** switch_as_x: a tomada original por trás da “luz” */
  source?: { entityId: string; invert: boolean } | null;
}

/** Quais entidades do HA são o liga/desliga de um aparelho Tuya (id da Tuya + código do comando). */
export function localCandidates(registry: Map<string, RegistryItem>): Map<string, LocalTarget> {
  const out = new Map<string, LocalTarget>();
  const direct = (id: string): LocalTarget | null => {
    const e = registry.get(id);
    if (!e || e.platform !== 'tuya' || e.category || !/^(light|switch)\./.test(id)) return null;
    const m = new RegExp(`^tuya\\.([a-z0-9]{16,24}?)(${POWER_CODES})$`, 'i').exec(e.uniqueId);
    return m ? { deviceId: m[1]!, code: m[2]! } : null;
  };
  for (const [id, e] of registry) {
    const t = e.platform === 'switch_as_x' && /^(light|switch)\./.test(id) ? (e.source && !e.source.invert ? direct(e.source.entityId) : null) : direct(id);
    if (t) out.set(id, t);
  }
  return out;
}

/** Liga/desliga um aparelho direto pela rede. Resolve só quando ele confirma que aceitou. */
export function sendLocal(host: string, version: string, localKey: string, deviceId: string, dps: Record<string, unknown>, timeoutMs: number, port = 6668): Promise<void> {
  if (version !== '3.3' && version !== '3.4' && version !== '3.5') return Promise.reject(new Error(`protocolo ${version} não suportado`));
  const key = Buffer.from(localKey, 'latin1');
  const v35 = version === '3.5';
  const session = version !== '3.3'; // 3.4 e 3.5 combinam uma chave de sessão antes do comando
  return new Promise((resolve, reject) => {
    let done = false;
    let buf = Buffer.alloc(0);
    let sessionKey = key;
    let negotiated = false;
    const nonce = randomBytes(16);
    const controlCmd = session ? 0x0d : 0x07;
    const sock = connect({ host, port, noDelay: true });
    const finish = (err?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sock.destroy();
      if (err) reject(err);
      else resolve();
    };
    const timer = setTimeout(() => finish(new Error('aparelho não respondeu na rede local')), timeoutMs);
    const write = (seq: number, cmd: number, plain: Buffer, k: Buffer) => sock.write(v35 ? frame35(seq, cmd, plain, k) : frame(seq, cmd, enc(k, plain), k));
    const control = () => {
      const t = Math.floor(Date.now() / 1000);
      const header = Buffer.concat([Buffer.from(version), Buffer.alloc(12)]);
      if (session) {
        write(3, controlCmd, Buffer.concat([header, Buffer.from(JSON.stringify({ protocol: 5, t, data: { dps } }))]), sessionKey);
      } else {
        const json = Buffer.from(JSON.stringify({ devId: deviceId, uid: deviceId, t: String(t), dps }));
        sock.write(frame(1, controlCmd, Buffer.concat([header, enc(key, json)])));
      }
    };
    const handle = (cmd: number, body: Buffer) => {
      if (session && !negotiated && cmd === 0x04) {
        // Resposta do aparelho: nonce dele (16) + HMAC do nosso nonce (32), às vezes depois de um código (4)
        const plain = v35 ? body.subarray(body.length === 52 ? 4 : 0) : dec(key, body.length % 16 === 4 ? body.subarray(4) : body);
        const remote = plain.subarray(0, 16);
        if (!plain.subarray(16, 48).equals(hmac(key, nonce))) throw new BadKeyError();
        negotiated = true;
        write(2, 0x05, hmac(key, remote), key);
        const mixed = Buffer.from(nonce.map((b, i) => b ^ remote[i]!));
        sessionKey = v35 ? createCipheriv('aes-128-gcm', key, nonce.subarray(0, 12)).update(mixed) : enc(key, mixed, false);
        control();
      } else if (cmd === controlCmd && (!session || negotiated)) {
        const code = body.length >= 4 ? body.readUInt32BE(0) : 0;
        finish(code === 0 ? undefined : new BadKeyError(`aparelho recusou (${code})`));
      }
    };
    sock.on('connect', () => (session ? write(1, 0x03, nonce, key) : control()));
    const headLen = v35 ? 18 : 16;
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      try {
        while (!done && buf.length >= headLen) {
          if (buf.readUInt32BE(0) !== (v35 ? PREFIX_35 : PREFIX)) throw new Error('resposta inesperada');
          const len = buf.readUInt32BE(headLen - 4);
          if (len > 8192) throw new Error('resposta inesperada');
          const total = headLen + len + (v35 ? 4 : 0);
          if (buf.length < total) return;
          const cmd = buf.readUInt32BE(v35 ? 10 : 8);
          let body: Buffer;
          if (v35) {
            try {
              body = open35(buf.subarray(0, total), sessionKey);
            } catch {
              throw new BadKeyError();
            }
          } else body = buf.subarray(16, 16 + len - (session ? 36 : 8));
          buf = buf.subarray(total);
          handle(cmd, body);
        }
      } catch (err) {
        finish(err as Error);
      }
    });
    sock.on('error', (err) => finish(err));
    // Com a chave errada, muitos aparelhos só desligam na nossa cara
    sock.on('close', () => finish(new BadKeyError('o aparelho fechou a conexão')));
  });
}

/** O aparelho não aceitou a chave (pareado de novo no app?): vale buscar a chave outra vez */
export class BadKeyError extends Error {
  constructor(msg = 'chave local recusada') {
    super(msg);
  }
}

export interface LocalInfo {
  key: string;
  category: string;
  /** código do comando → número no protocolo local */
  dps: Record<string, number>;
}
const DAY = 24 * 3600_000;

/**
 * Controle Tuya pela rede da casa (sem passar pela nuvem), automático: quando um aparelho se anuncia na
 * rede e o HA o conhece como luz/tomada Tuya, busca a chave dele na nuvem e passa a comandar direto.
 * As chaves ficam guardadas só no servidor (arquivo 0600).
 */
export class TuyaLocal {
  private found = new Map<string, Found>();
  private targets = new Map<string, LocalTarget>();
  private infos: Record<string, LocalInfo & { at: number }> = {};
  private triedAt = new Map<string, number>();
  private skipUntil = new Map<string, number>();
  private udp: UdpSocket[] = [];
  private timers: NodeJS.Timeout[] = [];
  private syncing: Promise<void> | null = null;

  constructor(
    private readonly candidates: () => Promise<Map<string, LocalTarget>>,
    private readonly fetchInfo: (deviceId: string) => Promise<LocalInfo>,
    private readonly cacheFile: string,
    private readonly warn: (msg: string) => void,
    private readonly timeoutMs = 1500,
  ) {}

  start() {
    try {
      this.infos = (JSON.parse(readFileSync(this.cacheFile, 'utf8')) as { devices?: Record<string, LocalInfo & { at: number }> }).devices ?? {};
    } catch {
      /* primeira vez */
    }
    // 6667: anúncios normais; 7000: respostas dos aparelhos 3.5, que só falam quando perguntados
    for (const port of [6667, 7000]) {
      const udp = createSocket({ type: 'udp4', reuseAddr: true });
      udp.on('message', (msg, r) => this.onAnnounce(msg, r.address));
      udp.on('error', (err) => this.warn(`Tuya local: porta ${port}: ${err.message}`));
      udp.bind(port, () => {
        if (port !== 7000) return;
        udp.setBroadcast(true);
        this.probe(udp);
        this.every(60_000, () => this.probe(udp));
      });
      this.udp.push(udp);
    }
    this.every(5 * 60_000, () => void this.sync());
  }

  private every(ms: number, fn: () => void) {
    const t = setInterval(fn, ms);
    t.unref();
    this.timers.push(t);
  }

  private probe(udp: UdpSocket) {
    for (const list of Object.values(networkInterfaces())) {
      for (const n of list ?? []) {
        // Só a rede da casa: pula o próprio servidor e as pontes do Docker (172.16–31)
        if (n.family !== 'IPv4' || n.internal || /^172\.(1[6-9]|2\d|3[01])\./.test(n.address)) continue;
        const mask = n.netmask.split('.').map(Number);
        const broadcast = n.address.split('.').map((o, i) => (Number(o) | (~mask[i]! & 255))).join('.');
        udp.send(frame35(0, 0x25, Buffer.from(JSON.stringify({ from: 'app', ip: n.address })), UDP_KEY), 7000, broadcast, () => undefined);
      }
    }
  }

  stop() {
    this.timers.forEach(clearInterval);
    this.timers = [];
    this.udp.forEach((u) => u.close());
    this.udp = [];
  }

  onAnnounce(msg: Buffer, ip: string) {
    try {
      const plain = msg.readUInt32BE(0) === PREFIX_35 ? open35(msg, UDP_KEY) : dec(UDP_KEY, msg.subarray(20, -8));
      const text = plain.toString();
      const j = JSON.parse(text.slice(text.indexOf('{'))) as { gwId?: string; version?: string };
      if (!j.gwId || !j.version || !/^[a-z0-9]{10,40}$/i.test(j.gwId)) return;
      if (!this.found.has(j.gwId) && this.found.size >= 200) return;
      const isNew = !this.found.has(j.gwId);
      this.found.set(j.gwId, { ip, version: j.version });
      if (isNew) void this.sync();
    } catch {
      /* anúncio de outro formato (inclusive a nossa própria pergunta) */
    }
  }

  /** Cruza o registro do HA com o que apareceu na rede e busca as chaves que faltam. */
  sync(): Promise<void> {
    return (this.syncing ??= this.doSync().finally(() => (this.syncing = null)));
  }

  private async doSync() {
    const c = await this.candidates().catch(() => new Map<string, LocalTarget>());
    if (c.size) this.targets = c; // HA fora do ar: mantém o que já sabia
    let changed = false;
    for (const id of new Set([...this.targets.values()].map((t) => t.deviceId))) {
      const now = Date.now();
      if (!this.found.has(id) || now - (this.infos[id]?.at ?? 0) < DAY || now - (this.triedAt.get(id) ?? 0) < 10 * 60_000) continue;
      this.triedAt.set(id, now);
      try {
        this.infos[id] = { ...(await this.fetchInfo(id)), at: now };
        changed = true;
      } catch (err) {
        this.warn(`Tuya local: não consegui os dados do aparelho ${id} (${(err as Error).message}).`);
      }
    }
    if (changed) await writeFile(this.cacheFile, JSON.stringify({ devices: this.infos }), { mode: 0o600 }).catch((err) => this.warn(`Tuya local: ${(err as Error).message}`));
  }

  private route(entityId: string) {
    const t = this.targets.get(entityId);
    const where = t && this.found.get(t.deviceId);
    const info = t && this.infos[t.deviceId];
    const dp = t && info?.dps[t.code];
    if (!t || !where || !info?.key || dp === undefined || !CATEGORIES.has(info.category) || !['3.3', '3.4', '3.5'].includes(where.version)) return null;
    return { deviceId: t.deviceId, where, key: info.key, dp };
  }

  /** O aparelho pode ser comandado pela rede da casa */
  handles(entityId: string) {
    return this.route(entityId) !== null;
  }

  /** true = o aparelho confirmou; false = não deu pela rede local (quem chama usa a nuvem) */
  async power(entityId: string, on: boolean): Promise<boolean> {
    const r = this.route(entityId);
    if (!r || Date.now() < (this.skipUntil.get(entityId) ?? 0)) return false;
    try {
      await sendLocal(r.where.ip, r.where.version, r.key, r.deviceId, { [r.dp]: on }, this.timeoutMs);
      return true;
    } catch (err) {
      this.skipUntil.set(entityId, Date.now() + COOLDOWN_MS);
      this.warn(`Tuya local: ${entityId}: ${(err as Error).message}; usando a nuvem.`);
      if (err instanceof BadKeyError && this.infos[r.deviceId]) {
        this.infos[r.deviceId]!.at = 0;
        void this.sync();
      }
      return false;
    }
  }
}
