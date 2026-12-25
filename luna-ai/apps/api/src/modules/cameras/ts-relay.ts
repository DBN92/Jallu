import type { Writable } from 'node:stream';

const PKT = 188;
/** Limite do que fica guardado por câmera (dois intervalos entre quadros-chave costumam dar 1 a 3 MB) */
const MAX_BYTES = 12 * 1024 * 1024;
/** Quem assiste e ficou muito para trás é desligado, para não encher a memória */
const MAX_BEHIND = 24 * 1024 * 1024;
/** Com menos vídeo do que isto desde o último quadro-chave, começa pelo anterior (o vídeo abre sem esperar) */
const MIN_BACKLOG_MS = 1500;

interface Gop {
  at: number;
  bytes: number;
  chunks: Buffer[];
}

/**
 * Repasse do vídeo original da câmera (MPEG-TS, sem recodificar), guardando na memória os últimos segundos
 * a partir de um quadro-chave. Quem abre o vídeo começa por eles, sem reconectar na câmera nem esperar o
 * próximo quadro-chave (nas Yoosee, um a cada ~4 s).
 */
export class TsRelay {
  private rest: Buffer = Buffer.alloc(0);
  private pat: Buffer | null = null;
  private pmt: Buffer | null = null;
  private prev: Gop | null = null;
  private cur: Gop | null = null;
  private sinks = new Set<{ out: Writable; started: boolean; onBehind: () => void }>();

  /** Quando a câmera começou a mandar vídeo (null = ainda não chegou nada) */
  firstDataAt: number | null = null;

  push(data: Buffer) {
    this.firstDataAt ??= Date.now();
    let buf = this.rest.length ? Buffer.concat([this.rest, data]) : data;
    // Realinha se perder o passo (todo pacote TS começa com 0x47)
    if (buf.length && buf[0] !== 0x47) {
      const i = buf.indexOf(0x47);
      buf = i < 0 ? Buffer.alloc(0) : buf.subarray(i);
    }
    const end = buf.length - (buf.length % PKT);
    let from = 0;
    for (let p = 0; p < end; p += PKT) {
      const pid = ((buf[p + 1]! & 0x1f) << 8) | buf[p + 2]!;
      if (pid === 0) {
        this.pat = Buffer.from(buf.subarray(p, p + PKT));
        const pmtPid = this.pmtPid(this.pat);
        if (pmtPid !== null) this.pmtPidNow = pmtPid;
      } else if (pid === this.pmtPidNow) this.pmt = Buffer.from(buf.subarray(p, p + PKT));
      // Início de quadro (payload_unit_start) com random_access_indicator = quadro-chave
      else if (buf[p + 1]! & 0x40 && buf[p + 3]! & 0x20 && buf[p + 4]! > 0 && buf[p + 5]! & 0x40) {
        this.emit(buf.subarray(from, p));
        from = p;
        this.keyframe();
      }
    }
    this.emit(buf.subarray(from, end));
    this.rest = Buffer.from(buf.subarray(end));
  }

  /** Liga um conversor: recebe os últimos segundos e segue ao vivo. Devolve a função que desliga. */
  attach(out: Writable, onBehind: () => void): () => void {
    const sink = { out, started: false, onBehind };
    if (this.cur) {
      const gops = this.prev && Date.now() - this.cur.at < MIN_BACKLOG_MS ? [this.prev, this.cur] : [this.cur];
      sink.started = true;
      for (const g of gops) for (const c of g.chunks) out.write(c);
    }
    this.sinks.add(sink);
    return () => void this.sinks.delete(sink);
  }

  private pmtPidNow = -1;
  private pmtPid(pat: Buffer): number | null {
    // Cabeçalho de 4 bytes, ponteiro, 8 bytes da tabela; depois programa (2) + PID do PMT (2)
    const o = 5 + pat[4]! + 8;
    return o + 4 <= PKT ? ((pat[o + 2]! & 0x1f) << 8) | pat[o + 3]! : null;
  }

  private keyframe() {
    this.prev = this.cur;
    this.cur = { at: Date.now(), bytes: 0, chunks: [] };
    const head = [this.pat, this.pmt].filter((b): b is Buffer => !!b);
    for (const h of head) this.store(h);
    for (const s of this.sinks) {
      if (s.started) continue;
      s.started = true;
      for (const h of head) s.out.write(h);
    }
  }

  private store(b: Buffer) {
    const g = this.cur;
    if (!g) return;
    g.chunks.push(b);
    g.bytes += b.length;
    if (g.bytes + (this.prev?.bytes ?? 0) > MAX_BYTES) this.prev = null;
    if (g.bytes > MAX_BYTES) this.cur = null; // câmera sem quadros-chave: não guarda; quem chegar espera o próximo
  }

  private emit(part: Buffer) {
    if (!part.length) return;
    const b = Buffer.from(part);
    this.store(b);
    for (const s of this.sinks) {
      if (!s.started) continue;
      if (s.out.writableLength > MAX_BEHIND) {
        this.sinks.delete(s);
        s.onBehind();
      } else s.out.write(b);
    }
  }
}
