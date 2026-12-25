import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { badRequest, notFound } from '../../lib/errors';
import { completeFill, fuelStats, type CarFuelRecord, type CarFuelStats, type FuelKind } from './car.fuel';
import type { CarObdReading } from './car.obd';
import { addFuelPoint, estimateTank, obdFuelSummary, type ObdFuelPoint, type ObdFuelSummary } from './car.obdfuel';

export type CarIcon = 'droplet' | 'disc' | 'wrench' | 'brake' | 'battery' | 'shield' | 'file' | 'filter' | 'wind' | 'belt' | 'car';
export type CarMode = 'both' | 'km' | 'date';
export type CarLevel = 'ok' | 'warn' | 'late' | 'unknown';

export interface CarInfo {
  model: string;
  year: number | null;
  nickname: string | null;
  color: string | null;
  plateEnd: string | null;
  uf: string | null;
  insurer: string | null;
  /** Capacidade do tanque (litros), informada no cadastro */
  tankL?: number | null;
  km: number;
  /** Quando o km foi informado pela última vez (ISO) */
  kmAt: string;
}

export interface CarItem {
  id: string;
  name: string;
  icon: CarIcon;
  /** both = por km e/ou tempo (o que vier primeiro) · km = só km · date = data fixa (seguro, IPVA) */
  mode: CarMode;
  everyKm: number | null;
  everyMonths: number | null;
  lastKm: number | null;
  /** AAAA-MM-DD */
  lastDate: string | null;
  /** Data fixa de vencimento (modo date), AAAA-MM-DD */
  dueDate: string | null;
  warnKm: number;
  warnDays: number;
  push: boolean;
  home: boolean;
  note: string | null;
}

export interface CarServiceRecord {
  id: string;
  date: string;
  km: number | null;
  itemIds: string[];
  /** Nomes do que foi feito (fica no histórico mesmo se o item for apagado) */
  names: string[];
  cost: number | null;
  place: string | null;
  note: string | null;
  photo: boolean;
}

interface Store {
  car: CarInfo | null;
  items: CarItem[];
  services: CarServiceRecord[];
  /** Abastecimentos (mais recentes no fim) */
  fuel: CarFuelRecord[];
  kmLog: { d: string; km: number }[];
  /** Avisos já mandados (chave → data) */
  sent: Record<string, string>;
  lastRun: string | null;
  /** Pré-cadastro automático: a tela pede para conferir os dados até o usuário salvar */
  review?: boolean;
  /** Onde o carro ficou (só o último local) */
  parked?: CarParked | null;
  /** Aviso “Conferiu o banco de trás?” ao desconectar do carro. auto = só depois que a Luiza nascer */
  backSeat?: BackSeatMode;
  /** Ponte do carro (OBD2 pelo tablet): última leitura e a última com o carro respondendo */
  obd?: CarObdStore;
}

export interface CarObdStore {
  last: CarObdReading | null;
  /** Última leitura com a ignição ligada (códigos, motor) */
  lastFull: CarObdReading | null;
  /** Histórico curto da bateria (carro desligado) */
  log: { at: string; v: number }[];
  /** Nível do tanque + distância a cada leitura com o carro ligado (viagens, consumo) */
  fuelLog?: ObdFuelPoint[];
  /** O carro informa o nível do tanque (null = ainda não sabemos) */
  fuelSupported?: boolean | null;
  /** Último nível do tanque lido (mesmo quando o carro não informa a distância) */
  fuelNow?: { at: string; fuel: number } | null;
  /** Último “rodado desde que apagaram os códigos” (para somar ao km do carro quem não tem hodômetro) */
  clr?: number | null;
  /** Último aviso “Leitura feita e atualizada” (ISO) */
  readPushAt?: string | null;
}

/** Aviso de leitura no celular: no máximo um a cada 30 min (com o motor ligado a ponte lê de minuto em minuto) */
const OBD_READ_PUSH_MS = 30 * 60_000;

/** Sem leitura da ponte por esse tempo = o carro saiu; a leitura seguinte é a chegada */
const KM_AWAY_MS = 15 * 60_000;
/** Na chegada, pergunta o km se ele tem pelo menos esses dias (e no máximo uma vez a cada esses dias) */
export const KM_ASK_DAYS = 3;

/** Bateria parada abaixo disso (duas leituras seguidas) = avisar */
export const OBD_LOW_V = 12.0;

export type BackSeatMode = 'auto' | 'on' | 'off';
export interface CarParked {
  lat: number;
  lon: number;
  /** precisão do GPS em metros, se veio */
  acc: number | null;
  at: string;
  via: 'atalho' | 'app';
  /** distância até a casa (m), se a casa está cadastrada em Ajustes › Localização */
  distM: number | null;
  home: boolean;
}

/** Distância em metros entre dois pontos (fórmula de haversine) */
export function distanceM(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const R = 6_371_000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(h)));
}

export interface CarItemStatus extends CarItem {
  level: CarLevel;
  nextKm: number | null;
  kmLeft: number | null;
  nextDate: string | null;
  daysLeft: number | null;
  /** Data prevista pelo ritmo de uso (quando vence por km) */
  estDate: string | null;
  /** 0..1: quanto do intervalo já passou */
  pct: number;
  /** Texto curto do que falta (“1.180 km”, “18 dias”, “mar/27”) */
  due: string;
}

export interface CarStatus {
  car: CarInfo | null;
  kmPerMonth: number;
  items: CarItemStatus[];
  services: CarServiceRecord[];
  fuel: CarFuelStats;
  parked: CarParked | null;
  backSeat: { mode: BackSeatMode; active: boolean };
  obd: { last: CarObdReading | null; lastFull: CarObdReading | null; low: boolean; fuel: ObdFuelSummary } | null;
  stats: { year: number; yearCost: number; perKm: number | null; byMonth: number[]; byKind: { name: string; cost: number }[] };
}

/** O que dá para escolher no cadastro (plano inicial). Intervalos comuns; o usuário ajusta pelo manual. */
export const PRESETS: Record<string, Omit<CarItem, 'id' | 'lastKm' | 'lastDate' | 'dueDate' | 'note'>> = {
  oil: { name: 'Troca de óleo e filtro', icon: 'droplet', mode: 'both', everyKm: 10000, everyMonths: 12, warnKm: 1000, warnDays: 15, push: true, home: true },
  rotation: { name: 'Rodízio e balanceamento', icon: 'disc', mode: 'km', everyKm: 10000, everyMonths: null, warnKm: 500, warnDays: 15, push: true, home: true },
  review: { name: 'Revisão', icon: 'wrench', mode: 'both', everyKm: 10000, everyMonths: 12, warnKm: 1000, warnDays: 20, push: true, home: true },
  brakes: { name: 'Freios (verificar)', icon: 'brake', mode: 'km', everyKm: 20000, everyMonths: null, warnKm: 1000, warnDays: 15, push: true, home: true },
  insurance: { name: 'Seguro', icon: 'shield', mode: 'date', everyKm: null, everyMonths: 12, warnKm: 0, warnDays: 30, push: true, home: true },
  ipva: { name: 'IPVA e licenciamento', icon: 'file', mode: 'date', everyKm: null, everyMonths: 12, warnKm: 0, warnDays: 15, push: true, home: true },
  belt: { name: 'Correia dentada', icon: 'belt', mode: 'both', everyKm: 60000, everyMonths: 60, warnKm: 2000, warnDays: 30, push: true, home: true },
  battery: { name: 'Bateria', icon: 'battery', mode: 'both', everyKm: null, everyMonths: 36, warnKm: 0, warnDays: 30, push: true, home: true },
};

const DAY = 86_400_000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const newId = () => randomBytes(6).toString('hex');
const ID_RE = /^[a-f0-9]{12}$/;
const toMs = (d: string) => Date.parse(`${d}T12:00:00Z`);
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

export function addMonths(d: string, n: number): string {
  const [y, m, day] = d.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(day, last));
  return t.toISOString().slice(0, 10);
}
const daysBetween = (a: string, b: string) => Math.round((toMs(b) - toMs(a)) / DAY);
const addDays = (d: string, n: number) => new Date(toMs(d) + n * DAY).toISOString().slice(0, 10);
const fmtKm = (n: number) => `${Math.round(n).toLocaleString('pt-BR')} km`;
const monthLabel = (d: string) => `${MONTHS[Number(d.slice(5, 7)) - 1]}/${d.slice(2, 4)}`;
const brDate = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;

/** Situação de um item, dado o km atual, o ritmo (km/mês) e a data de hoje */
export function itemStatus(it: CarItem, km: number | null, kmPerMonth: number, today: string): Omit<CarItemStatus, keyof CarItem> {
  let nextKm: number | null = null;
  let nextDate: string | null = null;
  const pcts: number[] = [];
  if (it.mode === 'date') {
    nextDate = it.dueDate;
    if (nextDate) pcts.push(1 - daysBetween(today, nextDate) / ((it.everyMonths ?? 12) * 30.44));
  } else {
    if (it.everyKm && it.lastKm != null) {
      nextKm = it.lastKm + it.everyKm;
      if (km != null) pcts.push((km - it.lastKm) / it.everyKm);
    }
    if (it.mode === 'both' && it.everyMonths && it.lastDate) {
      nextDate = addMonths(it.lastDate, it.everyMonths);
      pcts.push(daysBetween(it.lastDate, today) / daysBetween(it.lastDate, nextDate));
    }
  }
  const kmLeft = nextKm != null && km != null ? nextKm - km : null;
  const daysLeft = nextDate ? daysBetween(today, nextDate) : null;
  const perDay = Math.max(kmPerMonth, 1) / 30.44;
  const estDate = kmLeft != null ? addDays(today, Math.max(0, Math.round(kmLeft / perDay))) : null;
  let level: CarLevel = 'ok';
  if (kmLeft == null && daysLeft == null) level = 'unknown';
  else if ((kmLeft != null && kmLeft <= 0) || (daysLeft != null && daysLeft <= 0)) level = 'late';
  else if ((kmLeft != null && kmLeft <= it.warnKm) || (daysLeft != null && daysLeft <= it.warnDays)) level = 'warn';
  // Mostra o que vence primeiro: km (pelo ritmo de uso) ou data
  const kmDays = kmLeft != null ? kmLeft / perDay : Infinity;
  let due = 'definir';
  if (level === 'late') due = kmLeft != null && kmLeft <= 0 ? `passou ${fmtKm(-kmLeft)}` : daysLeft === 0 ? 'hoje' : `atrasado ${-daysLeft!} d`;
  else if (kmLeft != null && kmDays <= (daysLeft ?? Infinity)) due = fmtKm(kmLeft);
  else if (daysLeft != null) due = daysLeft <= 60 ? `${daysLeft} dia${daysLeft === 1 ? '' : 's'}` : monthLabel(nextDate!);
  const pct = pcts.length ? Math.min(1, Math.max(0, ...pcts)) : 0;
  return { level, nextKm, kmLeft, nextDate, daysLeft, estDate, pct: Math.round(pct * 100) / 100, due };
}

/**
 * Carro da casa: plano de manutenção (por km, por tempo ou data fixa), quilometragem, serviços feitos
 * com valores e o aviso no celular quando algo chega perto. Tudo fica em data/car.json no servidor.
 */
export class CarService {
  private file: string;
  private photoDir: string;
  private s: Store;
  private timer: NodeJS.Timeout | null = null;
  /** Aviso no celular (ligado no app.ts ao push) */
  notify: (title: string, body: string, tag: string) => void = () => {};
  /** Lê a foto do visor da bomba (ligado no app.ts à Groq) */
  readPump: (jpeg: Buffer) => Promise<{ liters: number | null; total: number | null; price: number | null; fuel: FuelKind | null }> = async () => {
    throw badRequest('Leitura de foto indisponível.');
  };
  /** Algo mudou (atualiza as telas abertas) */
  changed: () => void = () => {};
  /** A Luiza já nasceu? (ligado no app.ts) — o aviso do banco de trás liga sozinho a partir daí */
  babyBorn: () => boolean = () => false;
  /** Aviso só para uma pessoa (ligado no app.ts ao push, preferindo o app do Carro) */
  notifyUser: (userId: string, title: string, body: string, tag: string) => void = () => {};

  constructor(
    dataDir: string,
    private readonly tz = 'America/Sao_Paulo',
    private readonly now: () => Date = () => new Date(),
    seed = false,
  ) {
    this.file = join(dataDir, 'car.json');
    this.photoDir = join(dataDir, 'car-notes');
    this.s = { car: null, items: [], services: [], fuel: [], kmLog: [], sent: {}, lastRun: null };
    try {
      if (existsSync(this.file)) this.s = { ...this.s, ...JSON.parse(readFileSync(this.file, 'utf8')) };
      else if (seed) this.seed();
    } catch {
      /* arquivo corrompido: começa vazio */
    }
  }

  /** Carro da casa já cadastrado com o plano comum; o usuário confere e ajusta (km, datas) */
  private seed() {
    this.s.car = { model: 'Peugeot 2008', year: null, nickname: null, color: 'Cinza grafite', plateEnd: null, uf: null, insurer: null, km: 0, kmAt: this.now().toISOString() };
    for (const key of ['oil', 'rotation', 'review', 'brakes', 'insurance', 'ipva']) this.s.items.push({ ...PRESETS[key]!, id: newId(), lastKm: null, lastDate: null, dueDate: null, note: null });
    this.s.review = true;
    this.save();
  }

  private save() {
    try {
      writeFileSync(this.file, JSON.stringify(this.s, null, 1), { mode: 0o600 });
    } catch {
      /* testes sem pasta de dados */
    }
    this.changed();
  }

  /** Hoje no fuso da casa (AAAA-MM-DD) */
  today(): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: this.tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(this.now());
  }
  private hour(): number {
    return Number(new Intl.DateTimeFormat('en-GB', { timeZone: this.tz, hour: '2-digit', hourCycle: 'h23' }).format(this.now()));
  }

  /** Ritmo de uso (km por mês) pelas anotações de km dos últimos 12 meses; 1.000 sem dados suficientes */
  kmPerMonth(): number {
    const today = this.today();
    const log = this.s.kmLog.filter((e) => daysBetween(e.d, today) <= 365).sort((a, b) => (a.d < b.d ? -1 : 1));
    if (log.length < 2) return 1000;
    const a = log[0]!;
    const b = log[log.length - 1]!;
    const days = daysBetween(a.d, b.d);
    if (days < 14 || b.km <= a.km) return 1000;
    return Math.round(((b.km - a.km) / days) * 30.44);
  }

  private logKm(d: string, km: number) {
    this.s.kmLog = this.s.kmLog.filter((e) => e.d !== d);
    this.s.kmLog.push({ d, km });
    this.s.kmLog.sort((a, b) => (a.d < b.d ? -1 : 1));
    if (this.s.kmLog.length > 120) this.s.kmLog = this.s.kmLog.slice(-120);
  }

  status(): CarStatus & { review: boolean } {
    const today = this.today();
    const rate = this.kmPerMonth();
    const km = this.s.car?.km ?? null;
    const rank = { late: 0, warn: 1, ok: 2, unknown: 3 } as const;
    const items = this.s.items.map((it) => ({ ...it, ...itemStatus(it, km, rate, today) }));
    // Mais urgente primeiro; empate pela data que vence antes (km previsto pelo ritmo ou data)
    items.sort((a, b) => rank[a.level] - rank[b.level] || firstDate(a).localeCompare(firstDate(b)));
    const year = Number(today.slice(0, 4));
    const ofYear = this.s.services.filter((r) => r.date.startsWith(String(year)));
    const byMonth = Array.from({ length: 12 }, (_, m) => ofYear.filter((r) => Number(r.date.slice(5, 7)) === m + 1).reduce((s, r) => s + (r.cost ?? 0), 0));
    const yearCost = byMonth.reduce((a, b) => a + b, 0);
    const kinds = new Map<string, number>();
    for (const r of ofYear) if (r.cost) kinds.set(r.names[0] ?? 'Outro', (kinds.get(r.names[0] ?? 'Outro') ?? 0) + r.cost);
    const startKm = this.s.kmLog.find((e) => e.d.startsWith(String(year)))?.km;
    const driven = km != null && startKm != null ? km - startKm : 0;
    const fs = fuelStats(this.s.fuel, today);
    return {
      car: this.s.car,
      review: !!this.s.review,
      kmPerMonth: rate,
      items,
      services: [...this.s.services].sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 60),
      fuel: fs,
      parked: this.s.parked ?? null,
      backSeat: this.backSeat(),
      obd: this.s.obd ? { last: this.s.obd.last, lastFull: this.s.obd.lastFull, low: this.obdLow(), fuel: this.obdFuel(fs, today) } : null,
      stats: {
        year,
        yearCost: Math.round(yearCost * 100) / 100,
        perKm: driven > 300 && yearCost ? Math.round((yearCost / driven) * 100) / 100 : null,
        byMonth,
        byKind: [...kinds].map(([name, cost]) => ({ name, cost })).sort((a, b) => b.cost - a.cost).slice(0, 4),
      },
    };
  }

  private backSeat() {
    const mode = this.s.backSeat ?? 'auto';
    return { mode, active: mode === 'on' || (mode === 'auto' && this.babyBorn()) };
  }
  setBackSeat(mode: BackSeatMode) {
    this.s.backSeat = mode;
    this.save();
    return this.status();
  }

  /**
   * Carro estacionado: guarda só o último local. Com a casa cadastrada, calcula a distância e se está em
   * casa (até 150 m, ou a precisão do GPS se for pior). Pelo Atalho (o iPhone desconectou do carro),
   * manda o lembrete do banco de trás quando ligado — só para quem estava no carro.
   */
  park(b: { lat: number; lon: number; acc: number | null; via: 'atalho' | 'app'; userId: string }, home: { lat: number; lon: number } | null) {
    if (!this.s.car) throw badRequest('Cadastre o carro primeiro.');
    if (!Number.isFinite(b.lat) || !Number.isFinite(b.lon) || Math.abs(b.lat) > 90 || Math.abs(b.lon) > 180 || (b.lat === 0 && b.lon === 0)) throw badRequest('Localização inválida.');
    const distM = home ? distanceM(home, b) : null;
    const lim = Math.max(150, Math.min(b.acc ?? 0, 500));
    const p: CarParked = { lat: Math.round(b.lat * 1e6) / 1e6, lon: Math.round(b.lon * 1e6) / 1e6, acc: b.acc != null ? Math.round(b.acc) : null, at: this.now().toISOString(), via: b.via, distM, home: distM != null && distM <= lim };
    this.s.parked = p;
    this.save();
    if (b.via === 'atalho' && this.backSeat().active) this.notifyUser(b.userId, 'Conferiu o banco de trás?', 'Você acabou de sair do carro. Olhe a cadeirinha antes de trancar.', 'car-backseat');
    return this.status();
  }

  /** Para a tela inicial: o item mais urgente que deve aparecer lá (ou null) */
  homeSummary(): { text: string; level: CarLevel } | null {
    if (!this.s.car) return null;
    const it = this.status().items.find((i) => i.home && (i.level === 'warn' || i.level === 'late'));
    if (!it) return null;
    return { text: `${shortName(it.name)} ${it.level === 'late' ? it.due : `em ${it.due}`}`, level: it.level };
  }

  /** Cadastro (primeira vez) ou edição dos dados do carro */
  setCar(b: Omit<CarInfo, 'kmAt'> & { presets?: string[]; insuranceDue?: string | null }) {
    const first = !this.s.car;
    const today = this.today();
    const kmChanged = this.s.car?.km !== b.km;
    this.s.car = { model: b.model, year: b.year, nickname: b.nickname, color: b.color, plateEnd: b.plateEnd, uf: b.uf, insurer: b.insurer, tankL: b.tankL ?? this.s.car?.tankL ?? null, km: b.km, kmAt: kmChanged || first ? this.now().toISOString() : this.s.car!.kmAt };
    if (kmChanged) {
      this.logKm(today, b.km);
      this.kmTypedByHand();
    }
    if (first && b.presets) {
      for (const key of b.presets) {
        const p = PRESETS[key];
        if (!p) continue;
        this.s.items.push({ ...p, id: newId(), lastKm: null, lastDate: null, dueDate: key === 'insurance' ? (b.insuranceDue ?? null) : null, note: null });
      }
    }
    this.s.review = false;
    const ins = this.s.items.find((i) => i.icon === 'shield');
    if (!first && ins && b.insuranceDue !== undefined) ins.dueDate = b.insuranceDue;
    this.save();
    return this.status();
  }

  /**
   * Km digitado (painel, abastecimento, serviço): a ponte recomeça a conta na próxima leitura, senão
   * somaria de novo o que o carro andou antes de o km ser acertado.
   */
  private kmTypedByHand() {
    if (this.s.obd) this.s.obd.clr = null;
  }

  setKm(km: number) {
    if (!this.s.car) throw badRequest('Cadastre o carro primeiro.');
    if (km < this.s.car.km - 50) throw badRequest(`O km não pode ser menor que o último (${fmtKm(this.s.car.km)}).`);
    this.s.car.km = km;
    this.s.car.kmAt = this.now().toISOString();
    this.kmTypedByHand();
    this.logKm(this.today(), km);
    // Abasteceu hoje e não anotou o km: este é o km daquele abastecimento (sem ele não há consumo nem tanque)
    const fill = this.s.fuel[this.s.fuel.length - 1];
    if (fill && fill.km == null && fill.date === this.today() && !this.s.fuel.some((f) => f.km != null && f.km > km)) fill.km = km;
    this.save();
    return this.status();
  }

  /** Abasteceu pela tela sem dizer o km: pergunta na hora (por voz, a própria Luna pergunta na conversa) */
  askKmAfterFuel(rec: CarFuelRecord) {
    const today = this.today();
    if (rec.km != null || rec.date !== today) return;
    this.s.sent.km = today;
    this.save();
    this.notify('Qual é o km do painel?', 'Faltou o km deste abastecimento. Com ele eu calculo o consumo e o tanque.', 'carro-km');
  }

  /** O carro chegou: se o km está velho, pergunta (este carro pode não informar o km pelo OBD2) */
  private askKmOnArrival(r: CarObdReading) {
    const c = this.s.car;
    if (!c || r.odometer != null || r.sinceClear != null) return;
    const today = this.today();
    const h = this.hour();
    if (h < 7 || h >= 22) return;
    if (daysBetween(c.kmAt.slice(0, 10), today) < KM_ASK_DAYS) return;
    const last = this.s.sent.km;
    if (last && daysBetween(last, today) < KM_ASK_DAYS) return;
    this.s.sent.km = today;
    this.notify('Quantos km está marcando?', `O último que eu tenho é ${fmtKm(c.km)}. Toque para digitar ou diga à Luna.`, 'carro-km');
  }

  saveItem(b: Omit<CarItem, 'id'> & { id?: string }) {
    if (b.id) {
      const it = this.s.items.find((i) => i.id === b.id);
      if (!it) throw notFound('Item não encontrado.');
      Object.assign(it, b);
    } else this.s.items.push({ ...b, id: newId() });
    this.save();
    return this.status();
  }

  removeItem(id: string) {
    this.s.items = this.s.items.filter((i) => i.id !== id);
    this.save();
    return this.status();
  }

  /**
   * Serviço feito: entra no histórico e zera os itens marcados (a próxima conta a partir dessa data e km).
   * Item de data fixa (seguro, IPVA) avança o vencimento em “a cada N meses”.
   */
  addService(b: { date: string; km: number | null; itemIds: string[]; extra: string | null; cost: number | null; place: string | null; note: string | null }) {
    if (!this.s.car) throw badRequest('Cadastre o carro primeiro.');
    if (!DATE_RE.test(b.date) || b.date > addDays(this.today(), 1)) throw badRequest('Data inválida.');
    const items = b.itemIds.map((id) => this.s.items.find((i) => i.id === id)).filter((i): i is CarItem => !!i);
    if (!items.length && !b.extra) throw badRequest('Marque o que foi feito.');
    for (const it of items) {
      if (it.mode === 'date') {
        const months = it.everyMonths ?? 12;
        let due = it.dueDate ?? addMonths(b.date, months);
        while (due <= b.date) due = addMonths(due, months);
        if (it.dueDate && due === it.dueDate && daysBetween(b.date, due) <= Math.max(it.warnDays, 60)) due = addMonths(due, months);
        it.dueDate = due;
      }
      it.lastDate = b.date;
      if (b.km != null) it.lastKm = b.km;
    }
    if (b.km != null) {
      this.logKm(b.date, b.km);
      if (b.km > this.s.car.km) {
        this.s.car.km = b.km;
        this.s.car.kmAt = this.now().toISOString();
        this.kmTypedByHand();
      }
    }
    const rec: CarServiceRecord = { id: newId(), date: b.date, km: b.km, itemIds: items.map((i) => i.id), names: [...items.map((i) => i.name), ...(b.extra ? [b.extra] : [])], cost: b.cost, place: b.place, note: b.note, photo: false };
    this.s.services.push(rec);
    this.save();
    return { record: rec, status: this.status() };
  }

  removeService(id: string) {
    this.s.services = this.s.services.filter((r) => r.id !== id);
    rmSync(this.photoFile(id), { force: true });
    this.save();
    return this.status();
  }

  private photoFile(id: string) {
    if (!ID_RE.test(id)) throw badRequest('Serviço inválido.');
    return join(this.photoDir, `${id}.jpg`);
  }
  savePhoto(id: string, buf: Buffer) {
    const rec = this.s.services.find((r) => r.id === id);
    if (!rec) throw notFound('Serviço não encontrado.');
    this.writePhoto(id, buf);
    rec.photo = true;
    this.save();
    return this.status();
  }
  private writePhoto(id: string, buf: Buffer) {
    checkJpeg(buf);
    mkdirSync(this.photoDir, { recursive: true });
    writeFileSync(this.photoFile(id), buf, { mode: 0o600 });
  }
  async photo(id: string) {
    try {
      return await readFile(this.photoFile(id));
    } catch {
      throw notFound('Este serviço não tem foto da nota.');
    }
  }

  /**
   * Abastecimento: entra no consumo e no gasto; o km do painel (se veio) também atualiza o carro.
   * Dois de litros/total/preço bastam: o terceiro sai da conta.
   */
  addFuel(b: { date: string; km: number | null; liters: number | null; total: number | null; price?: number | null; fuel: FuelKind; full: boolean; place: string | null }) {
    if (!this.s.car) throw badRequest('Cadastre o carro primeiro.');
    if (!DATE_RE.test(b.date) || b.date > addDays(this.today(), 1)) throw badRequest('Data inválida.');
    const { liters, total, price } = completeFill({ liters: b.liters, total: b.total, price: b.price ?? null });
    if (!liters || !total || !price) throw badRequest('Informe pelo menos dois: litros, total ou preço por litro.');
    if (price < 1 || price > 20) throw badRequest('O preço por litro ficou fora do normal; confira os números.');
    if (b.km != null) {
      const before = this.s.fuel.filter((f) => f.km != null && f.date <= b.date).sort((x, y) => y.km! - x.km!)[0];
      if (before && b.km < before.km!) throw badRequest(`O km está menor que o do abastecimento de ${brDate(before.date)} (${fmtKm(before.km!)}).`);
      this.logKm(b.date, b.km);
      if (b.km > this.s.car.km) {
        this.s.car.km = b.km;
        this.s.car.kmAt = this.now().toISOString();
        this.kmTypedByHand();
      }
    }
    const rec: CarFuelRecord = { id: newId(), date: b.date, km: b.km, liters, total, price, fuel: b.fuel, full: b.full, place: b.place, photo: false };
    this.s.fuel.push(rec);
    if (this.s.fuel.length > 600) this.s.fuel = this.s.fuel.slice(-600);
    this.save();
    return { record: rec, status: this.status() };
  }

  removeFuel(id: string) {
    this.s.fuel = this.s.fuel.filter((f) => f.id !== id);
    rmSync(this.photoFile(id), { force: true });
    this.save();
    return this.status();
  }

  saveFuelPhoto(id: string, buf: Buffer) {
    const rec = this.s.fuel.find((f) => f.id === id);
    if (!rec) throw notFound('Abastecimento não encontrado.');
    this.writePhoto(id, buf);
    rec.photo = true;
    this.save();
    return this.status();
  }

  async fuelPhoto(id: string) {
    if (!this.s.fuel.some((f) => f.id === id && f.photo)) throw notFound('Este abastecimento não tem foto.');
    return readFile(this.photoFile(id));
  }

  /** Acha itens pelo nome falado (“óleo”, “pneu”, “seguro”) — para a Luna */
  findItems(words: string[]): { found: CarItem[]; unknown: string[] } {
    const norm = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    const syn: [RegExp, CarIcon][] = [
      [/oleo|filtro de oleo/, 'droplet'],
      [/pneu|rodizio|balanceamento|alinhamento/, 'disc'],
      [/revisao/, 'wrench'],
      [/freio|pastilha|disco/, 'brake'],
      [/bateria/, 'battery'],
      [/seguro/, 'shield'],
      [/ipva|licenciamento|documento/, 'file'],
      [/correia/, 'belt'],
    ];
    const found: CarItem[] = [];
    const unknown: string[] = [];
    for (const w of words) {
      const n = norm(w);
      let it = this.s.items.find((i) => norm(i.name).includes(n) || n.includes(norm(i.name)));
      if (!it) {
        const icon = syn.find(([re]) => re.test(n))?.[1];
        it = icon ? this.s.items.find((i) => i.icon === icon) : undefined;
      }
      if (it && !found.includes(it)) found.push(it);
      else if (!it) unknown.push(w);
    }
    return { found, unknown };
  }

  private obdFuel(fs: CarFuelStats, today: string): ObdFuelSummary {
    const o = this.s.obd!;
    const latest = [...this.s.fuel].sort((a, b) => b.date.localeCompare(a.date) || (b.km ?? 0) - (a.km ?? 0))[0];
    return obdFuelSummary({
      log: o.fuelLog ?? [],
      supported: o.fuelSupported ?? null,
      tankL: this.s.car?.tankL ?? null,
      tankEstimate: fs.tankL,
      price: latest?.price ?? null,
      fillsKmL: fs.avgKmL,
      fillsMonthCost: fs.monthCost,
      month: today.slice(0, 7),
      latest: o.fuelNow ?? null,
      calc: this.tankCalc(o.fuelSupported ?? null, fs),
    });
  }

  /** Carro que não informa o tanque: conta pelos abastecimentos e km */
  private tankCalc(supported: boolean | null, fs: CarFuelStats) {
    const c = this.s.car;
    if (supported !== false || !c) return null;
    const e = estimateTank(this.s.fuel, c.km, c.tankL ?? fs.tankL, fs.avgKmL);
    return e ? { ...e, at: c.kmAt } : null;
  }

  private obdLow() {
    const log = this.s.obd?.log ?? [];
    return log.length >= 2 && log.slice(-2).every((e) => e.v < OBD_LOW_V);
  }

  /**
   * Leitura nova da ponte do carro (tablet). Guarda, atualiza o km se o carro informar o hodômetro e
   * avisa no celular: luz de defeito/código novo (uma vez por conjunto de códigos) e bateria fraca
   * (duas leituras seguidas com o carro desligado, no máximo a cada 3 dias).
   */
  obdReport(r: CarObdReading) {
    const o = (this.s.obd ??= { last: null, lastFull: null, log: [] });
    const prevCodes = new Set([...(o.lastFull?.stored ?? []), ...(o.lastFull?.pending ?? []), ...(o.lastFull?.permanent ?? [])]);
    const arrived = !!o.last && Date.parse(r.at) - Date.parse(o.last.at) >= KM_AWAY_MS;
    o.last = r;
    const today = this.today();
    if (r.ecu) {
      o.lastFull = r;
      const codes = [...new Set([...r.stored, ...r.pending, ...r.permanent])].sort();
      const fresh = codes.filter((c) => !prevCodes.has(c));
      const key = `obd:${r.mil?.on ? 'mil' : ''}:${codes.join(',')}`;
      if ((r.mil?.on || fresh.length) && !this.s.sent[key]) {
        this.s.sent[key] = today;
        const list = codes.length ? codes.join(', ') : 'sem código informado';
        this.notify(r.mil?.on ? 'Luz de defeito acesa no carro' : `Código novo no carro: ${fresh.join(', ')}`, `${list}. Toque para ver; dá para perguntar à Luna o que significa.`, 'carro-obd');
      }
      if (r.fuelSupported != null) o.fuelSupported = r.fuelSupported;
      if (r.fuel != null) o.fuelNow = { at: r.at, fuel: r.fuel };
      const dist = r.odometer ?? r.sinceClear;
      if (r.fuel != null && dist != null) o.fuelLog = addFuelPoint(o.fuelLog ?? [], { at: r.at, km: dist, src: r.odometer != null ? 'odo' : 'clr', fuel: r.fuel });
      // Sem hodômetro: o quanto o contador andou desde a última leitura vai para o km do carro
      if (r.odometer == null && r.sinceClear != null) {
        const delta = o.clr != null ? r.sinceClear - o.clr : 0;
        if (this.s.car && delta > 0 && delta <= 2000) {
          this.s.car.km += delta;
          this.s.car.kmAt = this.now().toISOString();
          this.logKm(today, this.s.car.km);
        }
        o.clr = r.sinceClear;
      }
      if (r.odometer != null && this.s.car && r.odometer >= this.s.car.km && r.odometer - this.s.car.km < 20_000) {
        this.s.car.km = r.odometer;
        this.s.car.kmAt = this.now().toISOString();
        this.logKm(today, r.odometer);
      }
    } else if (r.battery != null && !r.running) {
      o.log.push({ at: r.at, v: r.battery });
      if (o.log.length > 300) o.log = o.log.slice(-300);
      const last = this.s.sent['obd-bat'];
      if (this.obdLow() && (!last || daysBetween(last, today) >= 3)) {
        this.s.sent['obd-bat'] = today;
        this.notify('Bateria do carro fraca', `Está em ${r.battery.toLocaleString('pt-BR', { minimumFractionDigits: 1 })} V com o carro parado. Ande com ele um pouco ou carregue, para não ficar sem partida.`, 'carro-bateria');
      }
    }
    // Carro respondeu (motor/ignição ligados): avisa no app Carro, uma vez por chegada ou saída
    if (r.ecu && (!o.readPushAt || this.now().getTime() - Date.parse(o.readPushAt) >= OBD_READ_PUSH_MS)) {
      o.readPushAt = this.now().toISOString();
      this.notify('Leitura feita e atualizada', this.readSummary(), 'carro-leitura');
    }
    if (arrived) this.askKmOnArrival(r);
    this.save();
    return this.status().obd;
  }

  /** “52.600 km · tanque ~46% · bateria 14,1 V · sem códigos” */
  private readSummary() {
    const st = this.status();
    const full = st.obd?.lastFull;
    const parts: string[] = [];
    if (st.car) parts.push(`${st.car.km.toLocaleString('pt-BR')} km`);
    const n = st.obd?.fuel?.now;
    if (n) parts.push(`tanque ${n.calc ? '~' : ''}${Math.round(n.pct)}%`);
    const v = full?.batteryEnd ?? full?.battery;
    if (v != null) parts.push(`bateria ${v.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} V`);
    if (full) {
      const codes = new Set([...full.stored, ...full.pending, ...full.permanent]).size;
      parts.push(full.mil?.on ? 'luz de defeito acesa' : codes ? `${codes} código${codes > 1 ? 's' : ''} de defeito` : 'sem códigos de defeito');
    }
    return parts.join(' · ') || 'Toque para ver o diagnóstico.';
  }

  /** Confere uma vez por dia (a partir das 9h) o que está chegando e avisa no celular */
  check() {
    const today = this.today();
    if (!this.s.car || this.s.lastRun === today || this.hour() < 9) return;
    this.s.lastRun = today;
    const st = this.status();
    for (const it of st.items) {
      if (!it.push || (it.level !== 'warn' && it.level !== 'late')) continue;
      const key = `${it.id}:${it.level}:${it.lastKm ?? ''}:${it.lastDate ?? ''}:${it.dueDate ?? ''}`;
      if (this.s.sent[key]) continue;
      this.s.sent[key] = today;
      const left =
        it.level === 'late'
          ? it.kmLeft != null && it.kmLeft <= 0
            ? `Passou ${fmtKm(-it.kmLeft)} do previsto.`
            : `Venceu em ${brDate(it.nextDate!)}.`
          : it.kmLeft != null && it.kmLeft <= it.warnKm
            ? `Faltam ~${fmtKm(it.kmLeft)} (você está com ${fmtKm(st.car!.km)}).`
            : `Vence em ${it.daysLeft} dia${it.daysLeft === 1 ? '' : 's'} (${brDate(it.nextDate!)}).`;
      this.notify(it.level === 'late' ? `${it.name}: passou do prazo` : `${it.name} chegando`, `${left} Toque para registrar quando fizer.`, `carro-${it.id}`);
    }
    // Lembrete de atualizar o km (o cálculo por km depende disso): a cada 10 dias sem atualização
    const since = daysBetween(this.s.car.kmAt.slice(0, 10), today);
    const last = this.s.sent.km;
    if (since >= 10 && (!last || daysBetween(last, today) >= 10)) {
      this.s.sent.km = today;
      this.notify('Atualizar a quilometragem?', `Faz ${since} dias desde a última. Toque e digite o km do painel.`, 'carro-km');
    }
    // Limpa avisos antigos (mais de 1 ano)
    for (const [k, d] of Object.entries(this.s.sent)) if (k !== 'km' && daysBetween(d, today) > 400) delete this.s.sent[k];
    this.save();
  }

  start() {
    this.stop();
    this.timer = setInterval(() => this.check(), 30 * 60_000);
    this.timer.unref?.();
    setTimeout(() => this.check(), 60_000).unref?.();
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

/** Foto do app: JPEG de até 4 MB */
export function checkJpeg(buf: Buffer) {
  if (buf.length < 500 || buf.length > 4 * 1024 * 1024) throw badRequest('A foto precisa ter até 4 MB.');
  if (!(buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)) throw badRequest('Envie a foto em JPEG.');
}

function firstDate(it: CarItemStatus): string {
  const ds = [it.estDate, it.nextDate].filter((d): d is string => !!d).sort();
  return ds[0] ?? '9999';
}
/** “Troca de óleo e filtro” → “óleo” para a tela inicial */
function shortName(name: string) {
  const n = name.toLowerCase();
  if (n.includes('óleo')) return 'óleo';
  if (n.includes('rodízio')) return 'rodízio';
  if (n.includes('ipva')) return 'IPVA';
  return name.length > 18 ? `${name.slice(0, 17)}…` : name.charAt(0).toLowerCase() + name.slice(1);
}
