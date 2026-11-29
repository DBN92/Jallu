import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { basename, extname, join, relative, sep } from 'node:path';
import { normalize } from '../../lib/text';

export interface FolderConfig {
  /** Caminho absoluto no servidor (ex.: /DATA/Gallery) */
  path: string;
  /** Nome amigável (ex.: Fotos) */
  label: string;
  /** Se as fotos desta pasta entram na busca de fotos */
  photos: boolean;
}
export interface FileHit {
  folder: string;
  path: string;
  name: string;
  sizeBytes: number;
  modified: string;
}
export interface PhotoEntry {
  id: string;
  path: string;
  name: string;
  folder: string;
  /** Data da foto (EXIF) ou, sem EXIF, a do arquivo */
  taken: number;
  fromExif: boolean;
  lat: number | null;
  lon: number | null;
  mtime: number;
}

const IMAGE = new Set(['.jpg', '.jpeg', '.png', '.heic', '.heif', '.webp']);
const VIDEO = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.avi', '.3gp']);
const DOC = new Set(['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.txt', '.odt', '.ods', '.csv', '.md']);
/** Pastas que nunca entram (sistema, segredos) */
const FORBIDDEN = /^\/(etc|proc|sys|dev|boot|root|run|var\/lib|usr|bin|sbin|lib|lib64|opt\/luna)(\/|$)|^\/$/;
const MAX_WALK = 60_000;

/** Lê EXIF (data e GPS) — exifr é carregado sob demanda */
type ExifFn = (path: string) => Promise<{ taken: number | null; lat: number | null; lon: number | null }>;
const readExif: ExifFn = async (path) => {
  try {
    const exifr = (await import('exifr')).default;
    const r = (await exifr.parse(path, { tiff: true, exif: true, gps: true, xmp: false, icc: false, iptc: false, jfif: false, ihdr: false, pick: ['DateTimeOriginal', 'CreateDate', 'latitude', 'longitude', 'GPSLatitude', 'GPSLongitude', 'GPSLatitudeRef', 'GPSLongitudeRef'] })) as
      | { DateTimeOriginal?: Date; CreateDate?: Date; latitude?: number; longitude?: number }
      | undefined;
    const d = r?.DateTimeOriginal ?? r?.CreateDate;
    return { taken: d instanceof Date && !Number.isNaN(d.getTime()) ? d.getTime() : null, lat: typeof r?.latitude === 'number' ? r.latitude : null, lon: typeof r?.longitude === 'number' ? r.longitude : null };
  } catch {
    return { taken: null, lat: null, lon: null };
  }
};

/**
 * Arquivos e fotos nas pastas que a pessoa liberou nos Ajustes — só leitura. Fora dessas pastas
 * nada é lido (nem por link simbólico). As fotos ganham um índice por data/GPS para a busca rápida.
 */
export class FilesService {
  private cfgFile: string;
  private indexFile: string;
  private thumbs: string;
  private photos = new Map<string, PhotoEntry>();
  private indexing: Promise<number> | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    dataDir: string,
    private readonly ffmpeg: () => string | null,
    private readonly exif: ExifFn = readExif,
  ) {
    mkdirSync(dataDir, { recursive: true });
    this.cfgFile = join(dataDir, 'files.json');
    this.indexFile = join(dataDir, 'photos-index.json');
    this.thumbs = join(dataDir, 'thumbs');
    try {
      for (const p of JSON.parse(readFileSync(this.indexFile, 'utf8')) as PhotoEntry[]) this.photos.set(p.id, p);
    } catch {
      /* primeiro uso */
    }
  }

  folders(): FolderConfig[] {
    try {
      const raw = JSON.parse(readFileSync(this.cfgFile, 'utf8')) as FolderConfig[];
      return Array.isArray(raw) ? raw : [];
    } catch {
      return [];
    }
  }

  /**
   * Caminho como a pessoa vê no ZimaOS → caminho no servidor: “ZimaOS-HD/Gallery” (nome do disco no app
   * Arquivos) vira /DATA/Gallery; sem barra no começo, tenta dentro de /DATA.
   */
  static resolvePath(input: string): string {
    let p = input.trim().replace(/\\/g, '/').replace(/\/+$/, '');
    p = p.replace(/^\/?zimaos[-_ ]?hd(?=\/|$)/i, '/DATA');
    if (!p.startsWith('/')) p = `/DATA/${p}`;
    return p.replace(/\/{2,}/g, '/') || '/';
  }

  /** Subpastas de uma pasta (para escolher navegando nos Ajustes): só em /DATA, /media e /mnt */
  async browse(path: string): Promise<{ path: string; parent: string | null; dirs: string[] }> {
    const p = FilesService.resolvePath(path || '/DATA');
    if (!/^\/(DATA|media|mnt)(\/|$)/.test(p) || p.split('/').some((s) => s === '..')) throw new Error('Só dá para escolher pastas dentro de /DATA, /media ou /mnt.');
    let entries;
    try {
      entries = await readdir(p, { withFileTypes: true });
    } catch {
      throw new Error(`Pasta não encontrada: ${p}`);
    }
    const dirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.') && !['lost+found', '@eaDir', '#recycle'].includes(e.name)).map((e) => e.name).sort((a, b) => a.localeCompare(b, 'pt-BR'));
    const parent = /^\/(DATA|media|mnt)$/.test(p) ? null : p.slice(0, p.lastIndexOf('/')) || null;
    return { path: p, parent, dirs };
  }

  /** Confere e salva as pastas liberadas (só caminhos que existem e não são do sistema) */
  saveFolders(list: FolderConfig[]): FolderConfig[] {
    const clean: FolderConfig[] = [];
    for (const f of list) {
      const p = FilesService.resolvePath(f.path);
      if (!p.startsWith('/') || FORBIDDEN.test(p) || p.split('/').some((s) => s === '..' || s.startsWith('.'))) throw new Error(`Pasta não permitida: ${p}. Use uma pasta de dados, como /DATA/Gallery.`);
      if (!existsSync(p) || !statSync(p).isDirectory()) throw new Error(`Pasta não encontrada no servidor: ${p}`);
      if (clean.some((c) => c.path === p)) continue;
      clean.push({ path: p, label: f.label.trim().slice(0, 40) || basename(p), photos: !!f.photos });
    }
    writeFileSync(this.cfgFile, JSON.stringify(clean, null, 2), { mode: 0o600 });
    void this.reindex();
    return clean;
  }

  /** O caminho real fica dentro de uma pasta liberada? (contra link simbólico para fora) */
  private inside(path: string): FolderConfig | null {
    let real: string;
    try {
      real = realpathSync(path);
    } catch {
      return null;
    }
    return (
      this.folders().find((f) => {
        let root = f.path;
        try {
          root = realpathSync(f.path);
        } catch {
          return false;
        }
        return real === root || real.startsWith(root + sep);
      }) ?? null
    );
  }

  /** Percorre uma pasta (sem ocultos e sem seguir links simbólicos), até um limite de itens */
  private async *walk(root: string, max = MAX_WALK): AsyncGenerator<{ path: string; size: number; mtime: number }> {
    const queue = [root];
    let n = 0;
    while (queue.length && n < max) {
      const dir = queue.shift()!;
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === '@eaDir' || e.name === '#recycle') continue;
        const p = join(dir, e.name);
        if (e.isDirectory()) queue.push(p);
        else if (e.isFile()) {
          try {
            const s = await stat(p);
            n++;
            yield { path: p, size: s.size, mtime: s.mtimeMs };
          } catch {
            /* sumiu */
          }
        }
        if (n >= max) break;
      }
    }
  }

  async search(opts: { query?: string; kind?: 'any' | 'image' | 'video' | 'doc'; since?: number; until?: number; limit?: number }): Promise<{ total: number; hits: FileHit[] }> {
    const words = normalize(opts.query ?? '')
      .split(/\s+/)
      .filter((w) => w.length > 1);
    const kinds = opts.kind === 'image' ? IMAGE : opts.kind === 'video' ? VIDEO : opts.kind === 'doc' ? DOC : null;
    const hits: FileHit[] = [];
    let total = 0;
    for (const f of this.folders()) {
      for await (const it of this.walk(f.path)) {
        const name = basename(it.path);
        if (kinds && !kinds.has(extname(name).toLowerCase())) continue;
        if (opts.since && it.mtime < opts.since) continue;
        if (opts.until && it.mtime > opts.until) continue;
        if (words.length) {
          const hay = normalize(relative(f.path, it.path));
          if (!words.every((w) => hay.includes(w))) continue;
        }
        total++;
        hits.push({ folder: f.label, path: relative(f.path, it.path), name, sizeBytes: it.size, modified: new Date(it.mtime).toISOString() });
      }
    }
    hits.sort((a, b) => b.modified.localeCompare(a.modified));
    return { total, hits: hits.slice(0, Math.min(opts.limit ?? 25, 50)) };
  }

  /** Tamanho de cada subpasta das pastas liberadas (as maiores primeiro) */
  async sizes(): Promise<{ folder: string; totalBytes: number; files: number; parts: { name: string; bytes: number }[] }[]> {
    const out = [];
    for (const f of this.folders()) {
      const parts = new Map<string, number>();
      let total = 0;
      let files = 0;
      for await (const it of this.walk(f.path, 200_000)) {
        total += it.size;
        files++;
        const top = relative(f.path, it.path).split(sep)[0]!;
        const key = top === basename(it.path) ? '(arquivos soltos)' : top;
        parts.set(key, (parts.get(key) ?? 0) + it.size);
      }
      out.push({ folder: f.label, totalBytes: total, files, parts: [...parts.entries()].map(([name, bytes]) => ({ name, bytes })).sort((a, b) => b.bytes - a.bytes).slice(0, 12) });
    }
    return out;
  }

  /* ---------- fotos ---------- */

  start(everyMs = 6 * 3600_000) {
    if (this.timer) return;
    setTimeout(() => void this.reindex(), 30_000).unref?.();
    this.timer = setInterval(() => void this.reindex(), everyMs);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Atualiza o índice: só lê o EXIF de fotos novas ou alteradas */
  async reindex(): Promise<number> {
    // Já indexando: espera a mesma rodada (em vez de responder com o índice incompleto)
    if (this.indexing) return this.indexing;
    this.indexing = this.doReindex().finally(() => (this.indexing = null));
    return this.indexing;
  }

  private async doReindex(): Promise<number> {
    const seen = new Set<string>();
    for (const f of this.folders().filter((x) => x.photos)) {
      for await (const it of this.walk(f.path, 200_000)) {
        if (!IMAGE.has(extname(it.path).toLowerCase())) continue;
        const id = createHash('sha1').update(it.path).digest('hex').slice(0, 16);
        seen.add(id);
        const old = this.photos.get(id);
        if (old && old.mtime === it.mtime) continue;
        const ex = await this.exif(it.path);
        this.photos.set(id, { id, path: it.path, name: basename(it.path), folder: f.label, taken: ex.taken ?? it.mtime, fromExif: ex.taken !== null, lat: ex.lat, lon: ex.lon, mtime: it.mtime });
      }
    }
    for (const id of [...this.photos.keys()]) if (!seen.has(id)) this.photos.delete(id);
    writeFileSync(this.indexFile, JSON.stringify([...this.photos.values()]), { mode: 0o600 });
    return this.photos.size;
  }

  photoCount() {
    return this.photos.size;
  }

  /** Fotos por período (e/ou texto no nome/pasta, ou perto de um ponto), mais novas primeiro */
  /** Todas as fotos do índice (para a leitura dos rostos) */
  photoList(): PhotoEntry[] {
    return [...this.photos.values()];
  }

  findPhotos(opts: { from?: number; to?: number; query?: string; near?: { lat: number; lon: number; km: number }; limit?: number; ids?: Set<string> }) {
    const words = normalize(opts.query ?? '')
      .split(/\s+/)
      .filter((w) => w.length > 1);
    const dist = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => {
      const r = Math.PI / 180;
      const x = (b.lon - a.lon) * r * Math.cos(((a.lat + b.lat) / 2) * r);
      const y = (b.lat - a.lat) * r;
      return Math.sqrt(x * x + y * y) * 6371;
    };
    const list = [...this.photos.values()].filter((p) => {
      if (opts.ids && !opts.ids.has(p.id)) return false;
      if (opts.from && p.taken < opts.from) return false;
      if (opts.to && p.taken > opts.to) return false;
      if (words.length && !words.every((w) => normalize(`${p.folder} ${p.path}`).includes(w))) return false;
      if (opts.near && (p.lat === null || p.lon === null || dist(opts.near, { lat: p.lat, lon: p.lon }) > opts.near.km)) return false;
      return true;
    });
    list.sort((a, b) => b.taken - a.taken);
    return { total: list.length, photos: list.slice(0, Math.min(opts.limit ?? 24, 60)) };
  }

  /** Arquivo da foto, se ainda estiver numa pasta liberada */
  photoPath(id: string): string | null {
    const p = this.photos.get(id);
    if (!p || !this.inside(p.path)) return null;
    return p.path;
  }

  /** Miniatura (ou versão grande, para HEIC) em JPEG, feita com o ffmpeg e guardada em cache */
  async image(id: string, size: 'thumb' | 'full'): Promise<{ path: string; type: string } | null> {
    const src = this.photoPath(id);
    if (!src) return null;
    const ext = extname(src).toLowerCase();
    if (size === 'full' && (ext === '.jpg' || ext === '.jpeg' || ext === '.png' || ext === '.webp')) return { path: src, type: ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg' };
    const ff = this.ffmpeg();
    if (!ff) return size === 'full' ? null : { path: src, type: 'image/jpeg' };
    mkdirSync(this.thumbs, { recursive: true });
    const out = join(this.thumbs, `${id}-${size}.jpg`);
    if (existsSync(out)) return { path: out, type: 'image/jpeg' };
    const width = size === 'thumb' ? 360 : 1600;
    const ok = await new Promise<boolean>((done) =>
      execFile(ff, ['-v', 'error', '-y', '-i', src, '-vf', `scale='min(${width},iw)':-2`, '-frames:v', '1', '-q:v', '5', out], { timeout: 30_000 }, (err) => done(!err && existsSync(out))),
    );
    return ok ? { path: out, type: 'image/jpeg' } : null;
  }
}
