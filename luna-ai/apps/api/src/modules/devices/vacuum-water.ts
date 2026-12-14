import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { DeviceDto, VacuumWater as VacuumWaterInfo } from '@luna/shared';
import { badRequest } from '../../lib/errors';

const ID_RE = /^vacuum\.[a-z0-9_]+$/;
export const DEFAULT_EVERY = 2;
export const MIN_EVERY = 1;
export const MAX_EVERY = 7;
/** Hora (fuso da casa) em que o aviso aparece no dia da troca */
export const REMIND_HOUR = 19;
const VERSION = 3;
const DAY_MS = 86_400_000;

interface Entry {
  /** A cada quantos dias trocar a água */
  every: number;
  /** Última troca (“Já troquei”); a contagem de dias parte daqui */
  lastReset: string;
  /** Quando ficou na hora de trocar (null = ainda não) */
  dueSince: string | null;
  /** Dia (fuso da casa) do último aviso no celular */
  notifiedDay: string | null;
  v: number;
}

/**
 * Lembrete da água do robô: a cada N dias (padrão 2) desde a última troca, às 19h, pede para esvaziar
 * a água suja e encher a limpa. Avisa no celular e mostra a animação nas telas; depois repete uma vez
 * por dia, às 19h, até alguém marcar “Já troquei”. (Contar limpezas não funcionou: o robô volta à base
 * no meio para lavar o pano e o contador dele não é confiável.)
 */
export class VacuumWater {
  private file: string;
  private data: Record<string, Entry> = {};
  private loaded = false;
  private timer: NodeJS.Timeout | null = null;
  /** Aviso no celular (ligado no app.ts) */
  notify: (title: string, body: string, entityId: string) => void = () => undefined;
  /** Mudou o estado: o app reenvia o aparelho para as telas */
  changed: (entityId: string) => void = () => undefined;

  constructor(
    dataDir: string,
    private readonly tz = 'America/Sao_Paulo',
    private readonly now = () => new Date(),
  ) {
    this.file = join(dataDir, 'vacuum-water.json');
  }

  async init() {
    try {
      const raw = JSON.parse(await readFile(this.file, 'utf8')) as Record<string, Partial<Entry>>;
      for (const [id, e] of Object.entries(raw)) if (ID_RE.test(id)) this.data[id] = this.fill(e);
    } catch {
      /* primeira vez */
    }
    this.loaded = true;
  }

  private fill(e: Partial<Entry> = {}): Entry {
    const old = e.v !== VERSION; // versões anteriores contavam limpezas (“every” era nº de limpezas)
    const every = !old && Number.isInteger(e.every) && e.every! >= MIN_EVERY && e.every! <= MAX_EVERY ? e.every! : DEFAULT_EVERY;
    const lastReset = e.lastReset && !Number.isNaN(Date.parse(e.lastReset)) ? e.lastReset : this.now().toISOString();
    return { every, lastReset, dueSince: old ? null : (e.dueSince ?? null), notifiedDay: old ? null : (e.notifiedDay ?? null), v: VERSION };
  }

  /** Robô novo começa a contar de agora. */
  private entry(id: string) {
    if (!this.data[id]) {
      this.data[id] = this.fill();
      if (this.loaded) void this.save().catch(() => undefined);
    }
    return this.data[id];
  }

  private saving: Promise<void> = Promise.resolve();
  /** Gravações em fila (duas ao mesmo tempo disputariam o mesmo arquivo temporário). */
  private save() {
    const run = async () => {
      await mkdir(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      await writeFile(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
      await rename(tmp, this.file);
    };
    const next = this.saving.then(run, run);
    this.saving = next.catch(() => undefined);
    return next;
  }

  /** Dia da troca (AAAA-MM-DD, fuso da casa) */
  private dueDay(e: Entry) {
    return addDays(this.day(new Date(e.lastReset)), e.every);
  }

  private isDue(e: Entry) {
    const today = this.day();
    const due = this.dueDay(e);
    return today > due || (today === due && this.hour() >= REMIND_HOUR);
  }

  info(entityId: string): VacuumWaterInfo {
    const e = this.entry(entityId);
    const days = Math.max(0, Math.round((Date.parse(this.day()) - Date.parse(this.day(new Date(e.lastReset)))) / DAY_MS));
    const due = !!e.dueSince || this.isDue(e);
    return { count: Math.min(days, e.every), every: e.every, due, dueSince: e.dueSince, lastReset: e.lastReset, nextDay: this.dueDay(e) };
  }

  /** Cada mudança de estado do robô: só garante que ele está na lista. */
  async observe(d: Pick<DeviceDto, 'entityId' | 'vacuum'>) {
    if (!this.loaded || !d.vacuum || !ID_RE.test(d.entityId)) return;
    this.entry(d.entityId);
  }

  async reset(entityId: string) {
    if (!ID_RE.test(entityId)) throw badRequest('Só aspiradores têm reservatório de água.');
    const e = this.entry(entityId);
    e.lastReset = this.now().toISOString();
    e.dueSince = null;
    e.notifiedDay = null;
    await this.save();
    this.changed(entityId);
    return this.info(entityId);
  }

  async setEvery(entityId: string, every: number) {
    if (!ID_RE.test(entityId)) throw badRequest('Só aspiradores têm reservatório de água.');
    if (!Number.isInteger(every) || every < MIN_EVERY || every > MAX_EVERY) throw badRequest(`Escolha de ${MIN_EVERY} a ${MAX_EVERY} dias.`);
    const e = this.entry(entityId);
    e.every = every;
    if (!this.isDue(e)) {
      e.dueSince = null;
      e.notifiedDay = null;
    }
    await this.save();
    this.changed(entityId);
    return this.info(entityId);
  }

  /** Confere a cada poucos minutos: chegou o dia (a partir das 19h)? Avisa uma vez por dia até a troca. */
  async tick(nameOf: (entityId: string) => string | undefined) {
    if (!this.loaded) return;
    const today = this.day();
    let dirty = false;
    for (const [id, e] of Object.entries(this.data)) {
      if (!this.isDue(e)) continue;
      const name = nameOf(id);
      if (!name) continue;
      if (!e.dueSince) {
        e.dueSince = this.now().toISOString();
        e.notifiedDay = today;
        dirty = true;
        this.notify(`Hora de cuidar da água do ${name}`, `Já faz ${e.every === 1 ? '1 dia' : `${e.every} dias`} da última troca: esvazie a água suja e encha a água limpa.`, id);
        this.changed(id);
      } else if (e.notifiedDay !== today && this.hour() >= REMIND_HOUR) {
        e.notifiedDay = today;
        dirty = true;
        this.notify(`A água do ${name} ainda precisa de troca`, 'Esvazie a água suja e encha a água limpa. Depois toque em “Já troquei”.', id);
      }
    }
    if (dirty) await this.save();
  }

  start(nameOf: (entityId: string) => string | undefined) {
    this.stop();
    const run = () => void this.tick(nameOf).catch(() => undefined);
    this.timer = setInterval(run, 5 * 60_000);
    this.timer.unref?.();
    setTimeout(run, 30_000).unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private day(at = this.now()) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: this.tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
  }
  private hour() {
    return Number(new Intl.DateTimeFormat('en-GB', { timeZone: this.tz, hour: '2-digit', hourCycle: 'h23' }).format(this.now()));
  }
}

function addDays(day: string, n: number) {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
