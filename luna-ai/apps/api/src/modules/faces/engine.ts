import { execFile, type ChildProcess } from 'node:child_process';
import { setPriority } from 'node:os';

/**
 * Motor de rostos: acha os rostos de uma foto (YuNet) e tira a “assinatura” de cada um (SFace, 128
 * números). Os dois modelos são pequenos, abertos (OpenCV Zoo) e rodam no próprio servidor, num único
 * núcleo. A foto é aberta pelo ffmpeg (que já decodifica JPEG/PNG/HEIC para as miniaturas).
 */

export interface DetectedFace {
  /** Caixa do rosto na foto (0–1, já com a orientação certa) */
  box: [number, number, number, number];
  score: number;
  /** Assinatura normalizada (comprimento 1): compara-se pelo produto escalar */
  emb: Float32Array;
}

export interface Image {
  w: number;
  h: number;
  /** RGB, 3 bytes por pixel */
  data: Uint8Array;
}

type Ort = typeof import('onnxruntime-node');
type Session = import('onnxruntime-node').InferenceSession;

const DET = 640;
/** Lado máximo da foto aberta (detecção em 640, recorte do rosto daqui para não perder detalhe) */
const MAX_SIDE = 1280;
const SCORE_MIN = 0.86;
/** Rostos menores que isso (em px na foto de 1280) saem borrados e confundem: ficam de fora */
const MIN_FACE = 44;

/** Pontos de referência do alinhamento (olhos, nariz, cantos da boca) no recorte 112×112 do SFace */
const REF: [number, number][] = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
];

/** Gira/espelha conforme a orientação EXIF (o ffmpeg abre a foto “deitada”) */
function orientFilter(o: number | null | undefined): string[] {
  switch (o) {
    case 2:
      return ['hflip'];
    case 3:
      return ['hflip', 'vflip'];
    case 4:
      return ['vflip'];
    case 5:
      return ['transpose=0'];
    case 6:
      return ['transpose=1'];
    case 7:
      return ['transpose=3'];
    case 8:
      return ['transpose=2'];
    default:
      return [];
  }
}

/** Filtros do ffmpeg para endireitar a foto (também usados no recorte das miniaturas de rosto) */
export const orientation = orientFilter;

/** Lê o cabeçalho “P6 largura altura 255” do PPM que o ffmpeg devolve */
export function parsePpm(buf: Buffer): Image | null {
  const m = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(buf.subarray(0, 40).toString('latin1'));
  if (!m) return null;
  const w = Number(m[1]);
  const h = Number(m[2]);
  const off = m[0].length;
  if (buf.length < off + w * h * 3) return null;
  return { w, h, data: new Uint8Array(buf.buffer, buf.byteOffset + off, w * h * 3) };
}

/** Abre a foto em RGB (até 1280 px), com o ffmpeg em prioridade baixa e um núcleo só */
export function decode(ffmpeg: string, path: string, orient: number | null, timeoutMs = 30_000): Promise<Image | null> {
  const vf = [...orientFilter(orient), `scale='if(gt(iw,ih),min(${MAX_SIDE},iw),-2)':'if(gt(iw,ih),-2,min(${MAX_SIDE},ih))'`].join(',');
  return new Promise((resolve) => {
    const child: ChildProcess = execFile(
      ffmpeg,
      ['-v', 'error', '-threads', '1', '-noautorotate', '-i', path, '-frames:v', '1', '-vf', vf, '-pix_fmt', 'rgb24', '-c:v', 'ppm', '-f', 'image2pipe', '-'],
      { encoding: 'buffer', maxBuffer: MAX_SIDE * MAX_SIDE * 3 + 1024, timeout: timeoutMs },
      (err, stdout) => resolve(err ? null : parsePpm(stdout)),
    );
    try {
      if (child.pid) setPriority(child.pid, 15);
    } catch {
      /* sem permissão: segue na prioridade normal */
    }
  });
}

/** Amostragem bilinear de um canal (0 = R, 1 = G, 2 = B) com borda presa */
function sample(img: Image, x: number, y: number, c: number): number {
  const { w, h, data } = img;
  x = Math.min(Math.max(x, 0), w - 1);
  y = Math.min(Math.max(y, 0), h - 1);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(x0 + 1, w - 1);
  const y1 = Math.min(y0 + 1, h - 1);
  const fx = x - x0;
  const fy = y - y0;
  const a = data[(y0 * w + x0) * 3 + c]!;
  const b = data[(y0 * w + x1) * 3 + c]!;
  const d = data[(y1 * w + x0) * 3 + c]!;
  const e = data[(y1 * w + x1) * 3 + c]!;
  return (a * (1 - fx) + b * fx) * (1 - fy) + (d * (1 - fx) + e * fx) * fy;
}

/** Entrada do YuNet: a foto reduzida para caber em 640×640 (resto preto), BGR 0–255, NCHW */
export function detInput(img: Image): { tensor: Float32Array; scale: number } {
  const scale = Math.min(DET / img.w, DET / img.h, 1);
  const out = new Float32Array(3 * DET * DET);
  const tw = Math.round(img.w * scale);
  const th = Math.round(img.h * scale);
  const plane = DET * DET;
  for (let y = 0; y < th; y++) {
    const sy = (y + 0.5) / scale - 0.5;
    for (let x = 0; x < tw; x++) {
      const sx = (x + 0.5) / scale - 0.5;
      const i = y * DET + x;
      out[i] = sample(img, sx, sy, 2); // B
      out[plane + i] = sample(img, sx, sy, 1); // G
      out[2 * plane + i] = sample(img, sx, sy, 0); // R
    }
  }
  return { tensor: out, scale };
}

interface RawFace {
  x: number;
  y: number;
  w: number;
  h: number;
  score: number;
  kps: [number, number][];
}

/** Decodifica as saídas do YuNet (2023mar): grades de 8, 16 e 32 px, com NMS */
export function decodeDetections(out: Record<string, Float32Array>, scoreMin = SCORE_MIN): RawFace[] {
  const faces: RawFace[] = [];
  for (const s of [8, 16, 32]) {
    const cls = out[`cls_${s}`]!;
    const obj = out[`obj_${s}`]!;
    const bbox = out[`bbox_${s}`]!;
    const kps = out[`kps_${s}`]!;
    const cols = DET / s;
    const rows = DET / s;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const score = Math.sqrt(Math.min(Math.max(cls[i]!, 0), 1) * Math.min(Math.max(obj[i]!, 0), 1));
        if (score < scoreMin) continue;
        const cx = (c + bbox[i * 4]!) * s;
        const cy = (r + bbox[i * 4 + 1]!) * s;
        const w = Math.exp(bbox[i * 4 + 2]!) * s;
        const h = Math.exp(bbox[i * 4 + 3]!) * s;
        const pts: [number, number][] = [];
        for (let n = 0; n < 5; n++) pts.push([(kps[i * 10 + 2 * n]! + c) * s, (kps[i * 10 + 2 * n + 1]! + r) * s]);
        faces.push({ x: cx - w / 2, y: cy - h / 2, w, h, score, kps: pts });
      }
    }
  }
  faces.sort((a, b) => b.score - a.score);
  const keep: RawFace[] = [];
  for (const f of faces) if (keep.every((k) => iou(k, f) < 0.3)) keep.push(f);
  return keep;
}

function iou(a: RawFace, b: RawFace) {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return inter / (a.w * a.h + b.w * b.h - inter);
}

/** Semelhança (rotação + escala + deslocamento) que leva os 5 pontos do rosto aos pontos de referência */
export function similarity(src: [number, number][], dst: [number, number][] = REF) {
  const n = src.length;
  let sx = 0, sy = 0, dx = 0, dy = 0; // prettier-ignore
  for (let i = 0; i < n; i++) {
    sx += src[i]![0];
    sy += src[i]![1];
    dx += dst[i]![0];
    dy += dst[i]![1];
  }
  sx /= n;
  sy /= n;
  dx /= n;
  dy /= n;
  let num1 = 0, num2 = 0, den = 0; // prettier-ignore
  for (let i = 0; i < n; i++) {
    const px = src[i]![0] - sx;
    const py = src[i]![1] - sy;
    const qx = dst[i]![0] - dx;
    const qy = dst[i]![1] - dy;
    num1 += px * qx + py * qy;
    num2 += px * qy - py * qx;
    den += px * px + py * py;
  }
  const a = den ? num1 / den : 1;
  const b = den ? num2 / den : 0;
  return { a, b, tx: dx - (a * sx - b * sy), ty: dy - (b * sx + a * sy) };
}

/** Recorte alinhado 112×112 para o SFace (RGB 0–255, NCHW), lido da foto grande */
export function alignedInput(img: Image, kps: [number, number][]): Float32Array {
  const { a, b, tx, ty } = similarity(kps);
  const k = a * a + b * b;
  const out = new Float32Array(3 * 112 * 112);
  const plane = 112 * 112;
  for (let v = 0; v < 112; v++) {
    for (let u = 0; u < 112; u++) {
      // Inverso de [a -b; b a]·p + t
      const qx = u - tx;
      const qy = v - ty;
      const px = (a * qx + b * qy) / k;
      const py = (-b * qx + a * qy) / k;
      const i = v * 112 + u;
      out[i] = sample(img, px, py, 0); // R
      out[plane + i] = sample(img, px, py, 1); // G
      out[2 * plane + i] = sample(img, px, py, 2); // B
    }
  }
  return out;
}

export function normalizeVec(v: Float32Array): Float32Array {
  let s = 0;
  for (const x of v) s += x * x;
  const n = Math.sqrt(s) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i]! / n;
  return out;
}

export function dot(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}

/** Os dois modelos carregados, num núcleo só (para não pesar no servidor) */
export class FaceEngine {
  private constructor(
    private readonly ort: Ort,
    private readonly det: Session,
    private readonly rec: Session,
  ) {}

  static async load(detPath: string, recPath: string): Promise<FaceEngine> {
    const ort = (await import('onnxruntime-node')) as Ort;
    const opts = { intraOpNumThreads: 1, interOpNumThreads: 1, executionMode: 'sequential' as const, logSeverityLevel: 3 as const };
    const det = await ort.InferenceSession.create(detPath, opts);
    const rec = await ort.InferenceSession.create(recPath, opts);
    return new FaceEngine(ort, det, rec);
  }

  async faces(img: Image): Promise<DetectedFace[]> {
    const { tensor, scale } = detInput(img);
    const res = await this.det.run({ input: new this.ort.Tensor('float32', tensor, [1, 3, DET, DET]) });
    const out: Record<string, Float32Array> = {};
    for (const [k, v] of Object.entries(res)) out[k] = v.data as Float32Array;
    const found: DetectedFace[] = [];
    for (const f of decodeDetections(out).slice(0, 20)) {
      // De volta para a foto de 1280
      const x = f.x / scale;
      const y = f.y / scale;
      const w = f.w / scale;
      const h = f.h / scale;
      if (Math.min(w, h) < MIN_FACE) continue;
      const kps = f.kps.map(([px, py]) => [px / scale, py / scale] as [number, number]);
      const r = await this.rec.run({ [this.rec.inputNames[0]!]: new this.ort.Tensor('float32', alignedInput(img, kps), [1, 3, 112, 112]) });
      const emb = normalizeVec(r[this.rec.outputNames[0]!]!.data as Float32Array);
      const cx = Math.max(0, x) / img.w;
      const cy = Math.max(0, y) / img.h;
      found.push({ box: [cx, cy, Math.min(w / img.w, 1 - cx), Math.min(h / img.h, 1 - cy)], score: f.score, emb });
    }
    return found;
  }

  async release() {
    await this.det.release().catch(() => undefined);
    await this.rec.release().catch(() => undefined);
  }
}
