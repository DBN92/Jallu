import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { cpus, loadavg } from 'node:os';
import { join } from 'node:path';
import { normalize } from '../../lib/text';
import type { FilesService } from '../files/files.service';
import { dot, normalizeVec, orientation, type DetectedFace, type Image } from './engine';

/** Modelos abertos do OpenCV Zoo (baixados uma vez, conferidos pelo SHA-256) */
export const MODELS = {
  det: {
    file: 'face_detection_yunet_2023mar.onnx',
    url: 'https://huggingface.co/opencv/face_detection_yunet/resolve/main/face_detection_yunet_2023mar.onnx',
    sha256: '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4',
  },
  rec: {
    file: 'face_recognition_sface_2021dec.onnx',
    url: 'https://huggingface.co/opencv/face_recognition_sface/resolve/main/face_recognition_sface_2021dec.onnx',
    sha256: '0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79',
  },
} as const;

/** Mesmo rosto: semelhança mínima com a média do grupo (o modelo separa bem: ≈0,8 iguais, ≈0,1 diferentes) */
export const SAME_PERSON = 0.45;
/** Horário da leitura automática (hora local): de madrugada, quando ninguém usa o servidor */
export const NIGHT = { from: 1, to: 6 };

export interface FaceRec {
  id: string;
  photoId: string;
  /** Caixa do rosto na foto endireitada (0–1) */
  box: [number, number, number, number];
  /** Orientação EXIF da foto (para recortar a miniatura certa) */
  o: number;
  /** Assinatura (Float32 em base64) */
  emb: string;
  personId: string | null;
  /** Pessoas a que este rosto NÃO pertence (a pessoa tocou no ✕) */
  not?: string[];
}
export interface PersonRec {
  id: string;
  name: string | null;
  /** “Ignorar”: some da lista, mas continua juntando os rostos dele (para não voltar a perguntar) */
  hidden: boolean;
}
interface Store {
  enabled: boolean;
  runNow: boolean;
  /** Fotos já lidas: id → data de modificação do arquivo (relê se mudar) */
  done: Record<string, number>;
  faces: FaceRec[];
  people: PersonRec[];
}

export type FacesState = 'off' | 'unavailable' | 'downloading' | 'waiting' | 'reading' | 'paused' | 'done' | 'error';

export interface Engine {
  faces(img: Image): Promise<DetectedFace[]>;
  release(): Promise<void>;
}
export interface FacesDeps {
  /** Carrega o motor (testes usam um falso) */
  loadEngine?: (det: string, rec: string) => Promise<Engine>;
  decode?: (ffmpeg: string, path: string, orient: number | null) => Promise<Image | null>;
  orientationOf?: (path: string) => Promise<number | null>;
  fetch?: typeof fetch;
  now?: () => Date;
  load?: () => number;
  /** Pausa entre uma foto e outra (deixa o processador respirar) */
  restMs?: number;
}

const b64 = (v: Float32Array) => Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64');
const unb64 = (s: string) => {
  const b = Buffer.from(s, 'base64');
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
};
const newId = () => randomBytes(6).toString('hex');

/**
 * Rostos nas fotos: lê as fotos das pastas liberadas (de madrugada, uma por vez, em prioridade baixa),
 * agrupa os rostos parecidos em “pessoas” e deixa a pessoa dar nome a cada uma. Tudo fica no servidor:
 * nenhuma foto nem assinatura de rosto sai dele.
 */
export class FacesService {
  private file: string;
  private modelsDir: string;
  private cropDir: string;
  private s: Store = { enabled: false, runNow: false, done: {}, faces: [], people: [] };
  private embs = new Map<string, Float32Array>();
  /** Soma das assinaturas de cada pessoa (a média normalizada é o “rosto típico” dela) */
  private sums = new Map<string, Float32Array>();
  private state: FacesState = 'off';
  private detail = '';
  private running: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private dirty = 0;

  constructor(
    dataDir: string,
    private readonly files: FilesService,
    private readonly ffmpeg: () => string | null,
    private readonly tz: string,
    private readonly deps: FacesDeps = {},
  ) {
    this.file = join(dataDir, 'faces.json');
    this.modelsDir = join(dataDir, 'models');
    this.cropDir = join(dataDir, 'thumbs', 'faces');
    try {
      this.s = { ...this.s, ...(JSON.parse(readFileSync(this.file, 'utf8')) as Store) };
    } catch {
      /* primeira vez */
    }
    for (const f of this.s.faces) this.embs.set(f.id, unb64(f.emb));
    this.rebuildSums();
    this.state = this.s.enabled ? 'waiting' : 'off';
  }

  // ---------- estado e ajustes ----------

  status() {
    const photos = this.files.photoList();
    const done = photos.filter((p) => this.s.done[p.id] === p.mtime).length;
    const counts = this.photoCounts();
    const cover = (id: string) => this.s.faces.filter((f) => f.personId === id).sort((a, b) => b.box[2] * b.box[3] - a.box[2] * a.box[3])[0]?.id ?? null;
    const person = (p: PersonRec) => ({ id: p.id, name: p.name, photos: counts.get(p.id) ?? 0, cover: cover(p.id) });
    const visible = this.s.people.filter((p) => !p.hidden && (counts.get(p.id) ?? 0) > 0);
    return {
      enabled: this.s.enabled,
      runNow: this.s.runNow,
      state: this.state,
      detail: this.detail,
      done,
      total: photos.length,
      faces: this.s.faces.length,
      night: NIGHT,
      people: visible.filter((p) => p.name).map(person).sort((a, b) => b.photos - a.photos),
      // Só quem aparece em 2+ fotos (rosto que aparece uma vez só é gente de passagem)
      unknown: visible
        .filter((p) => !p.name && (counts.get(p.id) ?? 0) >= 2)
        .map(person)
        .sort((a, b) => b.photos - a.photos)
        .slice(0, 40),
    };
  }

  setOptions(o: { enabled?: boolean; runNow?: boolean }) {
    if (o.enabled !== undefined) this.s.enabled = o.enabled;
    if (o.runNow !== undefined) this.s.runNow = o.runNow && this.s.enabled;
    if (!this.s.enabled) this.s.runNow = false;
    this.state = this.s.enabled ? (this.running ? this.state : 'waiting') : 'off';
    this.save();
    if (this.s.enabled) void this.tick();
    return this.status();
  }

  start(everyMs = 5 * 60_000) {
    this.stop();
    this.timer = setInterval(() => void this.tick(), everyMs);
    this.timer.unref();
    setTimeout(() => void this.tick(), 30_000).unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Espera a leitura em andamento terminar (testes) */
  async idle() {
    await this.running;
  }

  private night(): boolean {
    const d = this.deps.now?.() ?? new Date();
    const h = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: this.tz }).format(d));
    return h >= NIGHT.from && h < NIGHT.to;
  }

  /** Servidor ocupado (carga acima de 80% dos núcleos): a leitura espera */
  private busy(): boolean {
    const load = this.deps.load?.() ?? loadavg()[0]!;
    return load > Math.max(1, cpus().length) * 0.8;
  }

  /** Por que parar agora (null = pode continuar) */
  private stopReason(): { state: FacesState; detail: string } | null {
    if (!this.s.enabled) return { state: 'off', detail: '' };
    if (!this.s.runNow && !this.night()) return { state: 'waiting', detail: `Continua de madrugada (${NIGHT.from}h–${NIGHT.to}h).` };
    if (this.busy()) return { state: 'paused', detail: 'Servidor ocupado agora; tento de novo daqui a pouco.' };
    return null;
  }

  async tick() {
    if (this.running || !this.s.enabled) return;
    const pending = this.files.photoList().filter((p) => this.s.done[p.id] !== p.mtime);
    if (!pending.length) {
      this.state = 'done';
      this.detail = '';
      if (this.s.runNow) {
        this.s.runNow = false;
        this.save();
      }
      return;
    }
    const why = this.stopReason();
    if (why) {
      this.state = why.state;
      this.detail = why.detail;
      return;
    }
    this.running = this.run().finally(() => (this.running = null));
    await this.running;
  }

  // ---------- leitura ----------

  private async ensureModels(): Promise<{ det: string; rec: string } | null> {
    mkdirSync(this.modelsDir, { recursive: true });
    const out: Record<string, string> = {};
    for (const [key, m] of Object.entries(MODELS)) {
      const path = join(this.modelsDir, m.file);
      out[key] = path;
      if (existsSync(path) && statSync(path).size > 0) continue;
      this.state = 'downloading';
      this.detail = 'Baixando os modelos de rosto (≈39 MB, uma vez só)…';
      const res = await (this.deps.fetch ?? fetch)(m.url, { signal: AbortSignal.timeout(10 * 60_000) }).catch(() => null);
      if (!res?.ok) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      if (createHash('sha256').update(buf).digest('hex') !== m.sha256) return null;
      writeFileSync(`${path}.tmp`, buf);
      renameSync(`${path}.tmp`, path);
    }
    return { det: out.det!, rec: out.rec! };
  }

  private async run() {
    const ff = this.ffmpeg();
    if (!ff) {
      this.state = 'unavailable';
      this.detail = 'O ffmpeg não está instalado no servidor (rode o update da Luna).';
      return;
    }
    const models = await this.ensureModels();
    if (!models) {
      this.state = 'error';
      this.detail = 'Não consegui baixar os modelos de rosto. Tento de novo mais tarde.';
      return;
    }
    let engine: Engine;
    try {
      engine = this.deps.loadEngine ? await this.deps.loadEngine(models.det, models.rec) : await (await import('./engine')).FaceEngine.load(models.det, models.rec);
    } catch (e) {
      this.state = 'unavailable';
      this.detail = `O motor de rostos não carregou neste servidor (${(e as Error).message.slice(0, 80)}).`;
      return;
    }
    const decode = this.deps.decode ?? (await import('./engine')).decode;
    const orient = this.deps.orientationOf ?? readOrientation;
    this.state = 'reading';
    this.detail = '';
    try {
      this.forgetMissing();
      const pending = this.files
        .photoList()
        .filter((p) => this.s.done[p.id] !== p.mtime)
        .sort((a, b) => b.taken - a.taken); // as mais recentes primeiro
      for (const p of pending) {
        const why = this.stopReason();
        if (why) {
          this.state = why.state;
          this.detail = why.detail;
          break;
        }
        const path = this.files.photoPath(p.id);
        if (!path) continue;
        const o = (await orient(path)) ?? 1;
        const img = await decode(ff, path, o);
        const found = img ? await engine.faces(img).catch(() => [] as DetectedFace[]) : [];
        this.replaceFaces(p.id, found, o);
        this.s.done[p.id] = p.mtime;
        if (++this.dirty >= 25) this.save();
        await new Promise((r) => setTimeout(r, this.deps.restMs ?? 150));
      }
      if (this.state === 'reading') {
        this.state = 'done';
        this.s.runNow = false;
      }
    } finally {
      this.save();
      await engine.release();
    }
  }

  /** Fotos que saíram das pastas: os rostos delas somem também */
  private forgetMissing() {
    const ids = new Set(this.files.photoList().map((p) => p.id));
    const gone = this.s.faces.filter((f) => !ids.has(f.photoId));
    if (!gone.length) return;
    for (const f of gone) this.removeFace(f);
    for (const id of Object.keys(this.s.done)) if (!ids.has(id)) delete this.s.done[id];
  }

  private replaceFaces(photoId: string, found: DetectedFace[], o: number) {
    for (const f of this.s.faces.filter((x) => x.photoId === photoId)) this.removeFace(f);
    for (const d of found) {
      const rec: FaceRec = { id: newId(), photoId, box: d.box.map((v) => Math.round(v * 10000) / 10000) as FaceRec['box'], o, emb: b64(d.emb), personId: null };
      this.embs.set(rec.id, d.emb);
      this.s.faces.push(rec);
      this.assign(rec);
    }
  }

  private removeFace(f: FaceRec) {
    if (f.personId) this.addToSum(f.personId, this.embs.get(f.id)!, -1);
    this.embs.delete(f.id);
    this.s.faces = this.s.faces.filter((x) => x !== f);
    try {
      unlinkSync(join(this.cropDir, `${f.id}.jpg`));
    } catch {
      /* sem miniatura */
    }
  }

  /** Põe o rosto na pessoa mais parecida (ou cria uma pessoa nova, ainda sem nome) */
  private assign(f: FaceRec) {
    const emb = this.embs.get(f.id)!;
    let best: string | null = null;
    let bestSim = SAME_PERSON;
    // Duas pessoas diferentes na mesma foto: um rosto não entra numa pessoa que já está nela
    const inPhoto = new Set(this.s.faces.filter((x) => x.photoId === f.photoId && x.id !== f.id && x.personId).map((x) => x.personId));
    for (const [pid, sum] of this.sums) {
      if (f.not?.includes(pid) || inPhoto.has(pid)) continue;
      const sim = dot(emb, normalizeVec(sum));
      if (sim > bestSim) {
        bestSim = sim;
        best = pid;
      }
    }
    if (!best) {
      best = newId();
      this.s.people.push({ id: best, name: null, hidden: false });
    }
    f.personId = best;
    this.addToSum(best, emb, 1);
  }

  private addToSum(pid: string, emb: Float32Array, sign: 1 | -1) {
    const sum = this.sums.get(pid) ?? new Float32Array(emb.length);
    for (let i = 0; i < emb.length; i++) sum[i] = sum[i]! + sign * emb[i]!;
    this.sums.set(pid, sum);
  }

  private rebuildSums() {
    this.sums.clear();
    for (const f of this.s.faces) if (f.personId && this.embs.has(f.id)) this.addToSum(f.personId, this.embs.get(f.id)!, 1);
  }

  private photoCounts() {
    const by = new Map<string, Set<string>>();
    for (const f of this.s.faces) if (f.personId) (by.get(f.personId) ?? by.set(f.personId, new Set()).get(f.personId)!).add(f.photoId);
    return new Map([...by].map(([k, v]) => [k, v.size]));
  }

  private save() {
    this.dirty = 0;
    // Pessoas sem nenhum rosto (e sem nome) não precisam ficar guardadas
    const used = new Set(this.s.faces.map((f) => f.personId));
    this.s.people = this.s.people.filter((p) => p.name || p.hidden || used.has(p.id));
    try {
      writeFileSync(`${this.file}.tmp`, JSON.stringify(this.s));
      renameSync(`${this.file}.tmp`, this.file);
    } catch {
      /* sem pasta de dados (testes) */
    }
  }

  // ---------- pessoas ----------

  person(id: string) {
    const p = this.s.people.find((x) => x.id === id);
    if (!p) return null;
    const faces = this.s.faces.filter((f) => f.personId === id);
    const taken = new Map(this.files.photoList().map((x) => [x.id, x.taken]));
    const seen = new Set<string>();
    const sample = faces
      .sort((a, b) => (taken.get(b.photoId) ?? 0) - (taken.get(a.photoId) ?? 0))
      .filter((f) => !seen.has(f.photoId) && seen.add(f.photoId))
      .slice(0, 12)
      .map((f) => ({ faceId: f.id, photoId: f.photoId }));
    return { id: p.id, name: p.name, hidden: p.hidden, photos: new Set(faces.map((f) => f.photoId)).size, sample };
  }

  /**
   * Dá nome (ou tira) e esconde/mostra. Se já existe alguém com esse nome, as duas viram uma pessoa só
   * (é assim que se junta a Luiza bebê com a Luiza de hoje).
   */
  updatePerson(id: string, o: { name?: string | null; hidden?: boolean }) {
    const p = this.s.people.find((x) => x.id === id);
    if (!p) return null;
    if (o.hidden !== undefined) p.hidden = o.hidden;
    if (o.name !== undefined) {
      const name = o.name?.trim().replace(/\s+/g, ' ').slice(0, 40) || null;
      const twin = name ? this.s.people.find((x) => x.id !== id && x.name && normalize(x.name) === normalize(name)) : undefined;
      if (twin) {
        for (const f of this.s.faces) if (f.personId === id) f.personId = twin.id;
        twin.hidden = false;
        this.s.people = this.s.people.filter((x) => x.id !== id);
        this.rebuildSums();
        this.save();
        return this.person(twin.id);
      }
      p.name = name;
      if (name) p.hidden = false;
    }
    this.save();
    return this.person(id);
  }

  /** “Não é essa pessoa”: o rosto sai dela e não volta a entrar */
  rejectFace(faceId: string) {
    const f = this.s.faces.find((x) => x.id === faceId);
    if (!f || !f.personId) return false;
    const from = f.personId;
    this.addToSum(from, this.embs.get(f.id)!, -1);
    f.not = [...(f.not ?? []), from];
    f.personId = null;
    this.assign(f);
    this.save();
    return true;
  }

  /** Nomes conhecidos (para a IA dizer quem ela sabe achar) */
  names(): string[] {
    return [...new Set(this.s.people.filter((p) => p.name).map((p) => p.name!))];
  }

  /**
   * Fotos em que aparecem TODAS as pessoas pedidas (“minha esposa” → “Esposa”).
   * Devolve também os nomes que não reconheceu.
   */
  photosOf(names: string[]): { ids: Set<string>; matched: string[]; unknown: string[] } {
    const clean = (n: string) => normalize(n).replace(/\b(minha|meu|minhas|meus|a|o|da|do|de)\b/g, ' ').replace(/\s+/g, ' ').trim();
    const matched: string[] = [];
    const unknown: string[] = [];
    let ids: Set<string> | undefined;
    for (const raw of names) {
      const want = clean(raw);
      if (!want) continue;
      const people = this.s.people.filter((p) => p.name && (clean(p.name) === want || clean(p.name).split(' ')[0] === want));
      if (!people.length) {
        unknown.push(raw);
        continue;
      }
      matched.push(people[0]!.name!);
      const pids = new Set(people.map((p) => p.id));
      const mine = new Set(this.s.faces.filter((f) => f.personId && pids.has(f.personId)).map((f) => f.photoId));
      const prev: Set<string> | undefined = ids;
      ids = prev ? new Set([...prev].filter((x: string) => mine.has(x))) : mine;
    }
    return { ids: ids ?? new Set<string>(), matched, unknown };
  }

  /** Miniatura quadrada do rosto (feita pelo ffmpeg na primeira vez e guardada) */
  async crop(faceId: string): Promise<string | null> {
    const f = this.s.faces.find((x) => x.id === faceId);
    const ff = this.ffmpeg();
    const src = f ? this.files.photoPath(f.photoId) : null;
    if (!f || !ff || !src) return null;
    mkdirSync(this.cropDir, { recursive: true });
    const out = join(this.cropDir, `${f.id}.jpg`);
    if (existsSync(out)) return out;
    // Caixa um pouco maior que o rosto (pega cabelo e queixo), quadrada
    const [x, y, w, h] = f.box;
    const cx = x + w / 2;
    const cy = y + h / 2;
    const side = `min(min(iw,ih),1.7*max(iw*${w.toFixed(4)},ih*${h.toFixed(4)}))`;
    const vf = [
      ...orientation(f.o),
      `crop='${side}':'${side}':'max(0,min(iw-ow,iw*${cx.toFixed(4)}-ow/2))':'max(0,min(ih-oh,ih*${cy.toFixed(4)}-oh/2))'`,
      'scale=200:200',
    ].join(',');
    const ok = await new Promise<boolean>((done) =>
      execFile(ff, ['-v', 'error', '-y', '-threads', '1', '-noautorotate', '-i', src, '-frames:v', '1', '-vf', vf, '-q:v', '4', out], { timeout: 30_000 }, (err) => done(!err && existsSync(out))),
    );
    return ok ? out : null;
  }
}

/** Orientação EXIF (1 = em pé); exifr é carregado sob demanda */
async function readOrientation(path: string): Promise<number | null> {
  try {
    const exifr = (await import('exifr')).default;
    const o = await exifr.orientation(path);
    return typeof o === 'number' ? o : null;
  } catch {
    return null;
  }
}
