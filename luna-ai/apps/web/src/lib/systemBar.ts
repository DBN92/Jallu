/**
 * Contas da barra do sistema (tela inicial do Painel): formato, limites e variação.
 * Tudo puro, sem tela nem rede: os números vêm só de GET /api/server/status.
 */
export interface ServerStatusDto {
  uptimeHours: number;
  cpu: { cores: number; usagePct: number | null; load1: number };
  memory: { totalBytes: number; availableBytes: number; usedPct: number };
  temperatureC: number | null;
  disks: { totalBytes: number; freeBytes: number; usedPct: number }[];
}
export type BarLevel = 'ok' | 'warn' | 'late';
export type BarId = 'cpu' | 'memory' | 'temperature' | 'disk' | 'load' | 'uptime';
export interface BarItem {
  id: BarId;
  name: string;
  value: string;
  detail: string;
  level: BarLevel;
}

export const POLL_MS = 15_000;
/** Sem leitura boa há mais que isso (três tentativas): os números velhos saem da tela */
export const STALE_MS = 45_000;
const EMPTY = '—';
const GB = 1024 ** 3;

const num = (v: number, digits = 1) => v.toLocaleString('pt-BR', { maximumFractionDigits: digits });
const known = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

/** Limites da ficha: a partir de `warn` é atenção; a partir de `late` é crítico */
export const levelOf = (v: number | null | undefined, warn: number, late: number): BarLevel => (!known(v) ? 'ok' : v >= late ? 'late' : v >= warn ? 'warn' : 'ok');

export function sizeText(bytes: number): string {
  const gb = bytes / GB;
  return gb >= 1024 ? `${num(gb / 1024)} TB` : `${num(gb, gb < 100 ? 1 : 0)} GB`;
}

/** Variação desde a leitura anterior, em unidades inteiras; vazia quando não mudou ou não há com o que comparar */
export function deltaText(now: number | null | undefined, before: number | null | undefined): string {
  if (!known(now) || !known(before)) return '';
  const d = Math.round(now) - Math.round(before);
  return d === 0 ? '' : `${d > 0 ? '▲' : '▼'} ${Math.abs(d)}`;
}

export function uptimeText(hours: number): string {
  if (hours < 1) return 'menos de 1 h';
  if (hours < 24) return `${Math.floor(hours)} h`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? 'dia' : 'dias'}`;
}

/** Os itens da barra, sempre na mesma ordem. Sem leitura, cada um mostra “—” (nunca um número inventado). */
export function barItems(now: ServerStatusDto | null, before: ServerStatusDto | null = null): BarItem[] {
  // Vários discos: mostra o mais cheio, que é o que pede atenção primeiro
  const disk = now?.disks.reduce<ServerStatusDto['disks'][number] | null>((a, d) => (!a || d.usedPct > a.usedPct ? d : a), null);
  const cpu = now?.cpu.usagePct;
  const temp = now?.temperatureC;
  return [
    { id: 'cpu', name: 'Processador', value: known(cpu) ? `${Math.round(cpu)}%` : EMPTY, detail: deltaText(cpu, before?.cpu.usagePct), level: levelOf(cpu, 80, 95) },
    {
      id: 'memory',
      name: 'Memória',
      value: now ? `${num((now.memory.totalBytes - now.memory.availableBytes) / GB)} de ${sizeText(now.memory.totalBytes)}` : EMPTY,
      detail: now ? `${now.memory.usedPct}%` : '',
      level: levelOf(now?.memory.usedPct, 85, 95),
    },
    { id: 'temperature', name: 'Temperatura', value: known(temp) ? `${Math.round(temp)} °C` : EMPTY, detail: deltaText(temp, before?.temperatureC), level: levelOf(temp, 75, 85) },
    { id: 'disk', name: 'Disco livre', value: disk ? sizeText(disk.freeBytes) : EMPTY, detail: disk ? `${disk.usedPct}% usado` : '', level: levelOf(disk?.usedPct, 85, 95) },
    { id: 'load', name: 'Carga', value: now ? num(now.cpu.load1) : EMPTY, detail: now ? (now.cpu.load1 > now.cpu.cores ? 'alta' : 'normal') : '', level: 'ok' },
    { id: 'uptime', name: 'Ligado há', value: now ? uptimeText(now.uptimeHours) : EMPTY, detail: '', level: 'ok' },
  ];
}

/** O item que fica preso à esquerda: o mais grave (no empate, o primeiro da barra) */
export const pinnedItem = (items: BarItem[]): BarItem | null => items.find((i) => i.level === 'late') ?? items.find((i) => i.level === 'warn') ?? null;

export const levelText = (l: BarLevel) => (l === 'late' ? 'crítico' : l === 'warn' ? 'atenção' : '');
