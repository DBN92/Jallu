import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { DeviceDto, VacuumWater as VacuumWaterInfo } from '@luna/shared';
import { badRequest } from '../../lib/errors';

const ID_RE = /^vacuum\.[a-z0-9_]+$/;
/** Limpeza mais curta que isso não conta (teste, “Limpar” sem querer) */
export const MIN_RUN_MS = 3 * 60_000;
export const DEFAULT_EVERY = 4;
/**
 * Sem o contador do robô: parado na base por menos que isso e voltou a limpar = mesma limpeza
 * (robôs com estação voltam no meio para lavar o pano, encher água ou recarregar).
 */
export const SETTLE_MS = 45 * 60_000;
const STOPPED = new Set(['docked', 'idle']);
const VERSION = 2;

interface Entry {
  count: number;
  every: number;
  /** Início da limpeza em andamento (sobrevive a reinício do servidor) */
  since: string | null;
  /** Quando completou as N limpezas (null = ainda não) */
  dueSince: string | null;
  lastReset: string | null;
  /** Dia (fuso da casa) do último aviso no celular */
  notifiedDay: string | null;
  /** Parou na base em… (aguardando SETTLE_MS para confirmar que terminou) */
  endedAt: string | null;
  /** Contador total de limpezas do próprio robô quando a contagem estava em 0 */
  base: number | null;
  v: number;
}

/**
 * Lembrete da água do robô: conta as limpezas completas. Usa o contador do próprio robô quando a
 * integração informa; senão, conta quando ele limpou ≥ 3 min e ficou parado na base por 45 min
 * e, a cada N (padrão 4), pede para esvaziar a água suja e encher a limpa. Avisa no celular na hora
 * e depois uma vez por dia, a partir das 9h, até alguém marcar “Já troquei”.
 */
export class VacuumWater {
  private file: string;
  private data: Record<string, Entry> = {};
  private loaded = false;
  private timer: NodeJS.Timeout | null = null;
  private last = new Map<string, string>();
  /** Aviso no celular (ligado no app.ts) */
  notify: (title: string, body: string, entityId: string) => void = () => undefined;
  /** Mudou a contagem: o app reenvia o aparelho para as telas */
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
      for (const [id, e] of Object.entries(raw)) if (ID_RE.test(id)) this.data[id] = this.migrate(e);
    } catch {
      /* primeira vez */
    }
    this.loaded = true;
  }

  private fill(e: Partial<Entry> = {}): Entry {
    const every = Number.isInteger(e.every) && e.every! >= 2 && e.every! <= 10 ? e.every! : DEFAULT_EVERY;
    const base = typeof e.base === 'number' && Number.isFinite(e.base) ? e.base : null;
    return { count: Math.max(0, Number(e.count) || 0), every, since: e.since ?? null, dueSince: e.dueSince ?? null, lastReset: e.lastReset ?? null, notifiedDay: e.notifiedDay ?? null, endedAt: e.endedAt ?? null, base, v: VERSION };
  }

  /**
   * A 1ª versão contava cada volta à base (lavar pano, recarregar) como uma limpeza. A contagem antiga
   * não é confiável: se havia alguma, houve pelo menos uma limpeza de verdade, então fica 1.
   */
  private migrate(raw: Partial<Entry>): Entry {
    const e = this.fill(raw);
    if (raw.v === VERSION) return e;
    e.count = Math.min(e.count, 1);
    e.dueSince = e.count >= e.every ? e.dueSince : null;
    e.notifiedDay = null;
    e.since = null;
    e.base = null;
    return e;
  }

  private entry(id: string) {
    return (this.data[id] ??= this.fill());
  }

  private async save() {
    await mkdir(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    await rename(tmp, this.file);
  }

  info(entityId: string): VacuumWaterInfo {
    const e = this.data[entityId] ?? this.fill();
    return { count: Math.min(e.count, e.every), every: e.every, due: !!e.dueSince, dueSince: e.dueSince, lastReset: e.lastReset };
  }

  /** Cada mudança de estado do robô (vinda do Home Assistant). */
  async observe(d: Pick<DeviceDto, 'entityId' | 'name' | 'vacuum'>) {
    if (!this.loaded || !d.vacuum || !ID_RE.test(d.entityId)) return;
    const e = this.entry(d.entityId);
    const total = d.vacuum.extras?.stats.totalCount;
    // 1º caminho: o robô informa quantas limpezas já fez (Xiaomi Home). Só sobe quando a tarefa termina.
    if (typeof total === 'number' && Number.isFinite(total) && total >= 0) return this.fromRobot(d, e, total);

    // 2º caminho: pelas mudanças de fase, esperando o robô ficar parado na base antes de contar
    const phase = d.vacuum.phase;
    const prev = this.last.get(d.entityId);
    this.last.set(d.entityId, phase);
    if (prev === phase) return;
    const now = this.now().getTime();
    if (phase === 'cleaning') {
      if (e.endedAt && now - new Date(e.endedAt).getTime() < SETTLE_MS) {
        e.endedAt = null; // voltou à base só para lavar o pano / recarregar: mesma limpeza
        return this.save();
      }
      if (e.endedAt) await this.finish(d.entityId, d.name, e);
      if (!e.since) e.since = this.now().toISOString();
      return this.save();
    }
    if (STOPPED.has(phase) && e.since && !e.endedAt) {
      e.endedAt = this.now().toISOString();
      await this.save();
    }
  }

  private async fromRobot(d: Pick<DeviceDto, 'entityId' | 'name'>, e: Entry, total: number) {
    if (e.since || e.endedAt) {
      e.since = null;
      e.endedAt = null;
    }
    if (e.base === null || total < e.base) {
      // 1ª leitura (ou o robô zerou o contador): começa daqui, mantendo o que já foi contado
      e.base = Math.max(0, total - e.count);
      return this.save();
    }
    const count = total - e.base;
    if (count === e.count) return;
    e.count = count;
    this.checkDue(d.entityId, d.name, e);
    await this.save();
    this.changed(d.entityId);
  }

  /** Confirma a limpeza que terminou (2º caminho). */
  private async finish(entityId: string, name: string, e: Entry) {
    const ran = e.since && e.endedAt ? new Date(e.endedAt).getTime() - new Date(e.since).getTime() : 0;
    e.since = null;
    e.endedAt = null;
    if (ran < MIN_RUN_MS) return this.save();
    e.count += 1;
    this.checkDue(entityId, name, e);
    await this.save();
    this.changed(entityId);
  }

  private checkDue(entityId: string, name: string, e: Entry) {
    if (e.count < e.every || e.dueSince) return;
    e.dueSince = this.now().toISOString();
    e.notifiedDay = this.day();
    this.notify(`Hora de cuidar da água do ${name}`, `${e.every} limpezas desde a última troca: esvazie a água suja e encha a água limpa.`, entityId);
  }

  /** Robô parado na base há SETTLE_MS: a limpeza terminou de verdade (2º caminho). */
  async settle(nameOf: (entityId: string) => string | undefined) {
    const now = this.now().getTime();
    for (const [id, e] of Object.entries(this.data)) {
      if (!e.endedAt || now - new Date(e.endedAt).getTime() < SETTLE_MS) continue;
      await this.finish(id, nameOf(id) ?? 'robô', e);
    }
  }

  async reset(entityId: string) {
    if (!ID_RE.test(entityId)) throw badRequest('Só aspiradores têm reservatório de água.');
    const e = this.entry(entityId);
    e.base = e.base === null ? null : e.base + e.count;
    e.count = 0;
    e.dueSince = null;
    e.notifiedDay = null;
    e.lastReset = this.now().toISOString();
    await this.save();
    this.changed(entityId);
    return this.info(entityId);
  }

  async setEvery(entityId: string, every: number) {
    if (!ID_RE.test(entityId)) throw badRequest('Só aspiradores têm reservatório de água.');
    if (!Number.isInteger(every) || every < 2 || every > 10) throw badRequest('Escolha de 2 a 10 limpezas.');
    const e = this.entry(entityId);
    e.every = every;
    if (e.count >= every && !e.dueSince) e.dueSince = this.now().toISOString();
    if (e.count < every) e.dueSince = null;
    await this.save();
    this.changed(entityId);
    return this.info(entityId);
  }

  /** Lembrete diário (a partir das 9h, uma vez por dia) enquanto não trocarem a água. */
  async daily(nameOf: (entityId: string) => string | undefined) {
    if (this.hour() < 9) return;
    const today = this.day();
    let dirty = false;
    for (const [id, e] of Object.entries(this.data)) {
      if (!e.dueSince || e.notifiedDay === today) continue;
      const name = nameOf(id);
      if (!name) continue;
      e.notifiedDay = today;
      dirty = true;
      this.notify(`A água do ${name} ainda precisa de troca`, 'Esvazie a água suja e encha a água limpa. Depois toque em “Já troquei”.', id);
    }
    if (dirty) await this.save();
  }

  start(nameOf: (entityId: string) => string | undefined) {
    this.stop();
    this.timer = setInterval(() => void this.settle(nameOf).then(() => this.daily(nameOf)).catch(() => undefined), 5 * 60_000);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private day() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: this.tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(this.now());
  }
  private hour() {
    return Number(new Intl.DateTimeFormat('en-GB', { timeZone: this.tz, hour: '2-digit', hourCycle: 'h23' }).format(this.now()));
  }
}
