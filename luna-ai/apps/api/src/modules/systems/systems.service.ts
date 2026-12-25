import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { SystemConfigDto, SystemServiceDto, SystemStatusDto } from '@luna/shared';

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
/** Lê `systemctl show` (só leitura; o nome do serviço é validado antes) */
export type ShowFn = (unit: string) => Promise<Record<string, string> | null>;

const SLOW_MS = 1500;
const BLOCK_MS = 10 * 60_000;
const BLOCKS = 144; // 24 h
const DAYS = 30;
export const UNIT_RE = /^[a-zA-Z0-9@._-]{1,80}$/;

const PROPS = 'ActiveState,SubState,ActiveEnterTimestamp,NRestarts,MemoryCurrent,CPUUsageNSec,TasksCurrent,LoadState';
const runShow = (unit: string, unix: boolean) =>
  new Promise<Record<string, string> | null>((done) => {
    const args = ['show', unit.endsWith('.service') ? unit : `${unit}.service`, '--no-pager', ...(unix ? ['--timestamp=unix'] : []), '-p', PROPS];
    execFile('systemctl', args, { timeout: 5000 }, (err, out) => {
      if (err) return done(null);
      const r: Record<string, string> = {};
      for (const line of out.split('\n')) {
        const i = line.indexOf('=');
        if (i > 0) r[line.slice(0, i)] = line.slice(i + 1).trim();
      }
      done(r);
    });
  });
/** systemd novo aceita --timestamp=unix; nos antigos tenta de novo sem */
export const systemctlShow: ShowFn = async (unit) => (await runShow(unit, true)) ?? runShow(unit, false);

interface Live {
  state: SystemStatusDto['state'];
  latencyMs: number | null;
  httpStatus: number | null;
  checkedAt: number | null;
  fails: number;
  downSince: number | null;
  notified: boolean;
  error: string | null;
  service: SystemServiceDto | null;
  lastCpu: { ns: number; at: number } | null;
}
interface Stats {
  /** sysId → data (AAAA-MM-DD) → [verificações ok, total] */
  days: Record<string, Record<string, [number, number]>>;
  /** sysId → bloco de 10 min (número) → [soma ms, n, falhas, memória] */
  blocks: Record<string, Record<string, [number, number, number, number | null]>>;
}

const num = (v: string | undefined) => {
  if (!v || v === '[not set]' || v === 'infinity') return null;
  const n = Number(v);
  return Number.isFinite(n) && n < 1.8e19 ? n : null;
};
/** “@1764370000” (--timestamp=unix) ou “Sat 2026-11-28 21:03:44 -03” (systemd antigo) → ms */
export function parseStamp(v: string | undefined): number {
  if (!v || v === 'n/a') return NaN;
  if (v.startsWith('@')) return Number(v.slice(1)) * 1000;
  const m = v.match(/(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?: ([+-]\d{2})(\d{2})?)?/);
  if (!m) return NaN;
  return Date.parse(`${m[1]}T${m[2]}${m[3] ? `${m[3]}:${m[4] ?? '00'}` : ''}`);
}
const dayKey = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/**
 * Sistemas da casa: a cada minuto a Luna acessa o endereço de cada um (no ar? quanto demora?) e lê o
 * consumo do serviço no servidor pelo systemd (processador, memória, reinícios) — só leitura.
 * Avisa no celular quando um sistema cai (3 verificações seguidas) e quando volta.
 */
export class SystemsService {
  private file: string;
  private statsFile: string;
  private live = new Map<string, Live>();
  private stats: Stats;
  private timer: NodeJS.Timeout | null = null;
  private saveAt = 0;
  notify: (title: string, body: string, tag: string) => void = () => undefined;
  /** Desligado de propósito pela tela Sistemas: não avisa queda */
  isOff: (name: string) => Promise<boolean> = async () => false;

  constructor(
    dataDir: string,
    private readonly fetcher: FetchLike = fetch,
    private readonly show: ShowFn = systemctlShow,
    private readonly now: () => number = Date.now,
  ) {
    mkdirSync(dataDir, { recursive: true });
    this.file = join(dataDir, 'systems.json');
    this.statsFile = join(dataDir, 'systems-stats.json');
    try {
      this.stats = JSON.parse(readFileSync(this.statsFile, 'utf8')) as Stats;
    } catch {
      this.stats = { days: {}, blocks: {} };
    }
  }

  list(): SystemConfigDto[] {
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as SystemConfigDto[];
      return Array.isArray(raw) ? raw : [];
    } catch {
      return [];
    }
  }

  private write(list: SystemConfigDto[]) {
    writeFileSync(this.file, JSON.stringify(list, null, 2), { mode: 0o600 });
  }

  save(input: Omit<SystemConfigDto, 'id'> & { id?: string }): SystemConfigDto {
    const list = this.list();
    const clean: SystemConfigDto = {
      id: input.id && list.some((s) => s.id === input.id) ? input.id : randomUUID().slice(0, 8),
      name: input.name.trim().slice(0, 40),
      emoji: (input.emoji || '🖥').slice(0, 4),
      url: input.url?.trim() || null,
      unit: input.unit?.trim().replace(/\.service$/, '') || null,
    };
    const i = list.findIndex((s) => s.id === clean.id);
    if (i >= 0) list[i] = clean;
    else list.push(clean);
    this.write(list);
    this.live.delete(clean.id);
    void this.checkOne(clean);
    return clean;
  }

  remove(id: string) {
    this.write(this.list().filter((s) => s.id !== id));
    this.live.delete(id);
    delete this.stats.days[id];
    delete this.stats.blocks[id];
  }

  start(everyMs = 60_000) {
    if (this.timer) return;
    void this.checkAll();
    this.timer = setInterval(() => void this.checkAll(), everyMs);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.persist(true);
  }

  async checkAll() {
    await Promise.all(this.list().map((s) => this.checkOne(s)));
    this.persist();
  }

  private liveOf(id: string): Live {
    let l = this.live.get(id);
    if (!l) {
      l = { state: 'unknown', latencyMs: null, httpStatus: null, checkedAt: null, fails: 0, downSince: null, notified: false, error: null, service: null, lastCpu: null };
      this.live.set(id, l);
    }
    return l;
  }

  async checkOne(s: SystemConfigDto) {
    const l = this.liveOf(s.id);
    const t = this.now();
    // Serviço (processador, memória, reinícios)
    if (s.unit && UNIT_RE.test(s.unit)) {
      const r = await this.show(s.unit).catch(() => null);
      if (r && r.LoadState !== 'not-found') {
        const ns = num(r.CPUUsageNSec);
        let cpuPct: number | null = null;
        if (ns !== null && l.lastCpu && t > l.lastCpu.at) cpuPct = Math.max(0, Math.round(((ns - l.lastCpu.ns) / 1e6 / (t - l.lastCpu.at)) * 1000) / 10);
        l.lastCpu = ns !== null ? { ns, at: t } : null;
        const since = parseStamp(r.ActiveEnterTimestamp);
        l.service = { active: r.ActiveState === 'active', sub: r.SubState ?? '', since: Number.isFinite(since) ? new Date(since).toISOString() : null, restarts: num(r.NRestarts), memBytes: num(r.MemoryCurrent), cpuPct, tasks: num(r.TasksCurrent) };
      } else l.service = null;
    }
    // Endereço
    let ok: boolean;
    if (s.url) {
      const t0 = this.now();
      try {
        const res = await this.fetcher(s.url, { redirect: 'follow', signal: AbortSignal.timeout(10_000), headers: { 'user-agent': 'LunaCasa/1.0 (monitor)' } });
        void res.body?.cancel().catch(() => undefined);
        l.latencyMs = Math.max(1, this.now() - t0);
        l.httpStatus = res.status;
        ok = res.status < 500;
        l.error = ok ? null : `respondeu ${res.status}`;
      } catch (e) {
        l.latencyMs = null;
        l.httpStatus = null;
        ok = false;
        l.error = /timeout|abort/i.test(String((e as Error)?.name ?? e)) ? 'não respondeu em 10 s' : 'não foi possível conectar';
      }
    } else {
      ok = l.service?.active ?? false;
      l.latencyMs = null;
      l.error = ok ? null : l.service ? `serviço ${l.service.sub || 'parado'}` : 'serviço não encontrado';
    }
    l.checkedAt = t;
    if (ok) {
      if (l.notified) this.notify(`${s.name} voltou`, `Está no ar de novo${l.downSince ? ` (ficou fora ${Math.max(1, Math.round((t - l.downSince) / 60_000))} min)` : ''}.`, `sistema-${s.id}`);
      l.fails = 0;
      l.downSince = null;
      l.notified = false;
      l.state = l.latencyMs !== null && l.latencyMs > SLOW_MS ? 'slow' : 'ok';
    } else {
      l.fails++;
      if (l.fails >= 2) {
        l.state = 'down';
        l.downSince ??= t;
      }
      if (l.fails >= 3 && !l.notified && !(await this.isOff(s.name).catch(() => false))) {
        l.notified = true;
        this.notify(`${s.name} fora do ar`, `${l.error ?? 'Sem resposta'} nas últimas 3 verificações.`, `sistema-${s.id}`);
      }
    }
    // Estatísticas: dia (para os 30 dias) e blocos de 10 min (gráficos de 24 h)
    const d = ((this.stats.days[s.id] ??= {})[dayKey(t)] ??= [0, 0]);
    d[1]++;
    if (ok) d[0]++;
    const bk = String(Math.floor(t / BLOCK_MS));
    const b = ((this.stats.blocks[s.id] ??= {})[bk] ??= [0, 0, 0, null]);
    if (ok && l.latencyMs !== null) {
      b[0] += l.latencyMs;
      b[1]++;
    }
    if (!ok) b[2]++;
    if (l.service?.memBytes != null) b[3] = l.service.memBytes;
  }

  private persist(force = false) {
    const t = this.now();
    if (!force && t - this.saveAt < 10 * 60_000) return;
    this.saveAt = t;
    // Limpa o que passou da janela
    const oldestBlock = Math.floor(t / BLOCK_MS) - BLOCKS;
    const oldestDay = dayKey(t - DAYS * 86_400_000);
    for (const id of Object.keys(this.stats.blocks)) for (const k of Object.keys(this.stats.blocks[id]!)) if (Number(k) < oldestBlock) delete this.stats.blocks[id]![k];
    for (const id of Object.keys(this.stats.days)) for (const k of Object.keys(this.stats.days[id]!)) if (k < oldestDay) delete this.stats.days[id]![k];
    try {
      writeFileSync(this.statsFile, JSON.stringify(this.stats), { mode: 0o600 });
    } catch {
      /* sem disco: tenta na próxima */
    }
  }

  status(): SystemStatusDto[] {
    const t = this.now();
    const curBlock = Math.floor(t / BLOCK_MS);
    return this.list().map((s) => {
      const l = this.liveOf(s.id);
      const days = this.stats.days[s.id] ?? {};
      const blocks = this.stats.blocks[s.id] ?? {};
      const uptime30 = Array.from({ length: DAYS }, (_, i) => {
        const date = dayKey(t - (DAYS - 1 - i) * 86_400_000);
        const v = days[date];
        return { date, pct: v && v[1] ? Math.round((v[0] / v[1]) * 1000) / 10 : null };
      });
      const latency24: (number | null)[] = [];
      const mem24: (number | null)[] = [];
      for (let k = curBlock - BLOCKS + 1; k <= curBlock; k++) {
        const v = blocks[String(k)];
        latency24.push(v && v[1] ? Math.round(v[0] / v[1]) : null);
        mem24.push(v ? v[3] : null);
      }
      return {
        ...s,
        state: l.state,
        latencyMs: l.latencyMs,
        httpStatus: l.httpStatus,
        checkedAt: l.checkedAt ? new Date(l.checkedAt).toISOString() : null,
        downSince: l.downSince ? new Date(l.downSince).toISOString() : null,
        error: l.error,
        service: l.service,
        uptime30,
        latency24,
        mem24,
      };
    });
  }
}
