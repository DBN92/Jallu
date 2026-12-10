import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { badRequest, notFound } from '../../lib/errors';
import { GLU_MAIN, gluText, mergeGlu, stats, view, type GluMoment, type GluSettings, type Glucose, type GlucoseStatus } from './glucose';
import { BAG_SEED, FIRST_DAYS, VACCINES_SUS, curves, percentile, sizeAt, tipAt, type BagGroup, type GrowthKind, type VaccineWho } from './luiza.data';

export type Role = 'mamae' | 'papai';
export type Level = 'ok' | 'warn' | 'late' | 'done';

export interface Birth {
  date: string;
  time: string | null;
  weight: number | null;
  length: number | null;
  head: number | null;
}
/** Avisos no celular: cada um liga/desliga e tem o seu tempo */
export interface Alerts {
  /** Consultas e exames: na véspera (hora) e/ou horas antes */
  consulta: { on: boolean; dayBefore: string | null; hoursBefore: number | null };
  /** Remédios: minutos antes da dose e lembrar de novo se ninguém marcar “dei” */
  remedio: { on: boolean; minutesBefore: number; repeatMin: number };
  /** Alimentação: avisar quando passar X horas da última mamada (silêncio à noite opcional) */
  mamada: { on: boolean; everyHours: number; quietFrom: string | null; quietTo: string | null };
  /** Vacinas, mala e primeiros dias: uma vez por dia, a esta hora */
  daily: { on: boolean; at: string };
}
export const DEFAULT_ALERTS: Alerts = {
  consulta: { on: true, dayBefore: '20:00', hoursBefore: 2 },
  remedio: { on: true, minutesBefore: 0, repeatMin: 15 },
  mamada: { on: true, everyHours: 3, quietFrom: null, quietTo: null },
  daily: { on: true, at: '09:00' },
};
export interface Estimate {
  date: string;
  /** kg */
  weight: number | null;
  /** cm */
  length: number | null;
}
export interface Profile {
  name: string;
  /** Data prevista do parto */
  due: string | null;
  birth: Birth | null;
  /** A Luna (voz e chat) pode consultar e registrar */
  lunaAccess: boolean;
  /** Peso e tamanho estimados no último ultrassom (gestação) */
  estimate?: Estimate | null;
}
export interface AgendaItem {
  id: string;
  kind: 'consulta' | 'exame' | 'outro';
  title: string;
  date: string;
  time: string | null;
  place: string | null;
  note: string | null;
  done: boolean;
  by: string | null;
}
export interface Question {
  id: string;
  text: string;
  at: string;
  done: boolean;
  by: string | null;
}
export interface BagItem {
  id: string;
  group: BagGroup;
  text: string;
  done: boolean;
  by: string | null;
}
export interface Vaccine {
  id: string;
  who: VaccineWho;
  name: string;
  ageDays: number | null;
  fromWeek: number | null;
  note: string | null;
  doneDate: string | null;
  by: string | null;
}
export interface Growth {
  id: string;
  date: string;
  weight: number | null;
  length: number | null;
  head: number | null;
  by: string | null;
}
export type LogKind = 'mamada' | 'fralda' | 'sono' | 'remedio' | 'febre';
export interface LogEntry {
  id: string;
  kind: LogKind;
  /** ISO */
  at: string;
  /** Febre: temperatura · sono: minutos · mamada: minutos */
  value: number | null;
  detail: string | null;
  medId: string | null;
  by: string | null;
}
export interface Med {
  id: string;
  name: string;
  dose: string | null;
  everyHours: number;
  until: string | null;
  active: boolean;
}
export interface Milestone {
  id: string;
  date: string;
  text: string;
  by: string | null;
}

interface Store {
  profile: Profile;
  roles: Record<string, Role>;
  agenda: AgendaItem[];
  questions: Question[];
  bag: BagItem[];
  firstDone: Record<string, string>;
  vaccines: Vaccine[];
  growth: Growth[];
  logs: LogEntry[];
  meds: Med[];
  milestones: Milestone[];
  room: { temp: string | null; hum: string | null; camera?: string | null };
  roomAuto?: boolean;
  alerts?: Alerts;
  cameraAuto?: boolean;
  /** Controle glicêmico (diabetes gestacional) */
  glucose?: Glucose[];
  gluSettings?: Partial<GluSettings>;
  sent: Record<string, string>;
  lastRun: string | null;
}

export interface VaccineView extends Vaccine {
  level: Level;
  /** Data indicada (bebê já nascido) */
  dueDate: string | null;
  /** “2 meses”, “a partir de 28 semanas”, “em 3 dias” */
  when: string;
}
export interface AgendaView extends AgendaItem {
  daysLeft: number;
}
export interface FirstDayView {
  key: string;
  name: string;
  when: string;
  dueDate: string | null;
  done: string | null;
  level: Level;
}
export interface GrowthView extends Growth {
  ageDays: number | null;
  pWeight: number | null;
  pLength: number | null;
  pHead: number | null;
}
export interface MedView extends Med {
  lastAt: string | null;
  nextAt: string | null;
}

export interface LuizaStatus {
  profile: Profile;
  phase: 'gestacao' | 'bebe' | 'sem_data';
  myRole: Role | null;
  gestation: { weeks: number; days: number; daysLeft: number; pct: number; size: { kg: number; cm: number; like: string } | null; tip: string; estimate: (Estimate & { weeks: number; days: number }) | null } | null;
  age: { days: number; text: string } | null;
  agenda: AgendaView[];
  questions: Question[];
  bag: BagItem[];
  firstDays: FirstDayView[];
  vaccines: VaccineView[];
  growth: GrowthView[];
  logs: LogEntry[];
  today: { mamadas: number; fraldas: number; sonoMin: number; lastMamada: LogEntry | null; lastFebre: LogEntry | null };
  meds: MedView[];
  milestones: Milestone[];
  room: { temp: string | null; hum: string | null; camera?: string | null };
  alerts: Alerts;
  glucose: GlucoseStatus;
}

const DAY = 86_400_000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const toMs = (d: string) => Date.parse(`${d}T12:00:00Z`);
const daysBetween = (a: string, b: string) => Math.round((toMs(b) - toMs(a)) / DAY);
const addDays = (d: string, n: number) => new Date(toMs(d) + n * DAY).toISOString().slice(0, 10);
const newId = () => randomBytes(6).toString('hex');
export const ROLE_NAME: Record<Role, string> = { mamae: 'Mamãe', papai: 'Papai' };
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
export const brDate = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const plural = (n: number, s: string, p = `${s}s`) => `${n} ${n === 1 ? s : p}`;

/** “2 meses”, “1 ano e 3 meses”, “12 dias” */
export function ageText(days: number) {
  if (days < 0) return '';
  if (days < 30) return plural(days, 'dia');
  const months = Math.floor(days / 30.44);
  const rest = Math.round(days - months * 30.44);
  if (months < 12) return `${plural(months, 'mês', 'meses')}${rest > 0 ? ` e ${plural(rest, 'dia')}` : ''}`;
  const y = Math.floor(months / 12);
  const m = months % 12;
  return `${plural(y, 'ano')}${m ? ` e ${plural(m, 'mês', 'meses')}` : ''}`;
}
/** “2 meses” para a idade de uma vacina */
function ageLabel(days: number) {
  if (days === 0) return 'ao nascer';
  const m = Math.round(days / 30.44);
  return m < 24 ? plural(m, 'mês', 'meses') : plural(Math.round(m / 12), 'ano');
}
const inDays = (n: number) => (n === 0 ? 'hoje' : n === 1 ? 'amanhã' : n > 0 ? `em ${n} dias` : n === -1 ? 'ontem' : `há ${-n} dias`);

/**
 * Luiza: gestação (consultas, perguntas, mala, vacinas da mãe) e, depois do nascimento, vacinas,
 * crescimento nas curvas da OMS, rotina, remédios e marcos. Tudo em data/luiza.json, no servidor.
 */
export class LuizaService {
  private file: string;
  private s: Store;
  private timer: NodeJS.Timeout | null = null;
  /** Aviso no app Luiza; com userId, só para aquela pessoa */
  notify: (title: string, body: string, tag: string, userId?: string) => void = () => {};
  changed: () => void = () => {};
  /** Lê o valor da foto do visor do glicosímetro (Groq); trocado no app.ts */
  readGlucose: (jpeg: Buffer) => Promise<{ value: number | null }> = async () => {
    throw badRequest('Leitura de foto indisponível.');
  };

  constructor(
    dataDir: string,
    private readonly tz = 'America/Sao_Paulo',
    private readonly now: () => Date = () => new Date(),
    seed: { due: string | null } | null = null,
  ) {
    this.file = join(dataDir, 'luiza.json');
    this.s = this.empty();
    try {
      if (existsSync(this.file)) this.s = { ...this.s, ...JSON.parse(readFileSync(this.file, 'utf8')) };
      else if (seed) {
        this.s.profile.due = seed.due;
        this.save();
      }
    } catch {
      /* arquivo corrompido: começa do padrão */
    }
  }

  private empty(): Store {
    return {
      profile: { name: 'Luiza', due: null, birth: null, lunaAccess: true },
      roles: {},
      agenda: [],
      questions: [],
      bag: BAG_SEED.map(([group, text]) => ({ id: newId(), group, text, done: false, by: null })),
      firstDone: {},
      vaccines: VACCINES_SUS.map((v) => ({ ...v, id: newId(), doneDate: null, by: null })),
      growth: [],
      logs: [],
      meds: [],
      milestones: [],
      room: { temp: null, hum: null },
      sent: {},
      lastRun: null,
    };
  }

  private save() {
    try {
      writeFileSync(this.file, JSON.stringify(this.s, null, 1), { mode: 0o600 });
    } catch {
      /* testes sem pasta de dados */
    }
    this.changed();
  }

  today(): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: this.tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(this.now());
  }
  private hour(): number {
    return Number(new Intl.DateTimeFormat('en-GB', { timeZone: this.tz, hour: '2-digit', hourCycle: 'h23' }).format(this.now()));
  }
  private dayOf(iso: string) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: this.tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
  }
  /** Hora da casa agora, “HH:MM” */
  private nowHm() {
    return new Intl.DateTimeFormat('en-GB', { timeZone: this.tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(this.now());
  }
  get alerts(): Alerts {
    const a = this.s.alerts;
    return {
      consulta: { ...DEFAULT_ALERTS.consulta, ...a?.consulta },
      remedio: { ...DEFAULT_ALERTS.remedio, ...a?.remedio },
      mamada: { ...DEFAULT_ALERTS.mamada, ...a?.mamada },
      daily: { ...DEFAULT_ALERTS.daily, ...a?.daily },
    };
  }
  setAlerts(a: { [K in keyof Alerts]?: Partial<Alerts[K]> }, userId?: string | null) {
    const cur = this.alerts;
    this.s.alerts = {
      consulta: { ...cur.consulta, ...a.consulta },
      remedio: { ...cur.remedio, ...a.remedio },
      mamada: { ...cur.mamada, ...a.mamada },
      daily: { ...cur.daily, ...a.daily },
    };
    this.save();
    return this.status(userId);
  }
  private timeOf(iso: string) {
    return new Intl.DateTimeFormat('pt-BR', { timeZone: this.tz, hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
  }

  /** Data e hora da casa (AAAA-MM-DD, HH:MM) → ISO */
  localIso(date: string, time: string) {
    const guess = Date.parse(`${date}T${time}:00Z`);
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: this.tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(guess));
    const g = (t: string) => Number(parts.find((x) => x.type === t)?.value);
    const off = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute')) - guess;
    return new Date(guess - off).toISOString();
  }

  /** Quem registrou: “Mamãe”, “Papai” ou o nome do cadastro (enquanto não escolheu) */
  who(userId: string | null | undefined, fallback?: string | null): string | null {
    const r = this.roleOf(userId);
    return r ? ROLE_NAME[r] : (fallback ?? null);
  }
  /** Papel de quem está usando. Se o outro já escolheu, este fica com o que sobrou (sem perguntar). */
  roleOf(userId: string | null | undefined): Role | null {
    if (!userId) return null;
    const mine = this.s.roles[userId];
    if (mine) return mine;
    const taken = new Set(Object.values(this.s.roles));
    if (taken.size !== 1) return null;
    const role: Role = taken.has('papai') ? 'mamae' : 'papai';
    this.s.roles[userId] = role;
    this.save();
    return role;
  }
  setRole(userId: string, role: Role) {
    this.s.roles[userId] = role;
    this.save();
    return this.status(userId);
  }

  get name() {
    return this.s.profile.name;
  }
  get lunaAccess() {
    return this.s.profile.lunaAccess;
  }

  /** Dias de vida (nascida) */
  private ageDays(on = this.today()) {
    const b = this.s.profile.birth;
    return b ? daysBetween(b.date, on) : null;
  }

  status(userId?: string | null): LuizaStatus {
    const today = this.today();
    const p = this.s.profile;
    const birth = p.birth;
    const phase = birth ? 'bebe' : p.due ? 'gestacao' : 'sem_data';
    let gestation: LuizaStatus['gestation'] = null;
    let gaDays: number | null = null;
    if (!birth && p.due) {
      const daysLeft = daysBetween(today, p.due);
      gaDays = 280 - daysLeft;
      const weeks = Math.floor(gaDays / 7);
      const e = p.estimate;
      const eDays = e ? 280 - daysBetween(e.date, p.due) : 0;
      gestation = {
        weeks,
        days: gaDays - weeks * 7,
        daysLeft,
        pct: Math.max(0, Math.min(1, gaDays / 280)),
        size: sizeAt(weeks),
        tip: tipAt(weeks),
        estimate: e ? { ...e, weeks: Math.floor(eDays / 7), days: eDays % 7 } : null,
      };
    }
    const age = birth ? { days: daysBetween(birth.date, today), text: ageText(daysBetween(birth.date, today)) } : null;

    const vaccines: VaccineView[] = this.s.vaccines
      .map((v) => {
        if (v.doneDate) return { ...v, level: 'done' as Level, dueDate: null, when: `tomada em ${brDate(v.doneDate)}` };
        if (v.who === 'mae') {
          if (birth) return { ...v, level: 'ok' as Level, dueDate: null, when: 'depois do parto, conferir' };
          const from = v.fromWeek ?? 0;
          const ready = gaDays != null && gaDays >= from * 7;
          return { ...v, level: (ready ? 'warn' : 'ok') as Level, dueDate: null, when: from ? `a partir de ${from} semanas` : 'durante a gestação' };
        }
        const ad = v.ageDays ?? 0;
        if (!birth) return { ...v, level: 'ok' as Level, dueDate: null, when: ageLabel(ad) };
        const due = addDays(birth.date, ad);
        const n = daysBetween(today, due);
        const level: Level = n < -30 ? 'late' : n <= 7 ? 'warn' : 'ok';
        return { ...v, level, dueDate: due, when: n < 0 ? `desde ${brDate(due)}` : n <= 30 ? inDays(n) : `${ageLabel(ad)} · ${brDate(due)}` };
      })
      .sort((a, b) => (a.who === b.who ? (a.ageDays ?? a.fromWeek ?? 0) - (b.ageDays ?? b.fromWeek ?? 0) : a.who === 'mae' ? -1 : 1));

    const firstDays: FirstDayView[] = FIRST_DAYS.map((f) => {
      const done = this.s.firstDone[f.key] ?? null;
      const dueDate = birth ? addDays(birth.date, f.dueDays) : null;
      const n = dueDate ? daysBetween(today, dueDate) : null;
      return { key: f.key, name: f.name, when: f.when, dueDate, done, level: done ? 'done' : n == null ? 'ok' : n < 0 ? 'late' : n <= 3 ? 'warn' : 'ok' };
    });

    const growth: GrowthView[] = [...this.s.growth]
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((g) => {
        const d = birth ? daysBetween(birth.date, g.date) : null;
        const pc = (k: GrowthKind, x: number | null) => (d != null && x != null ? percentile(k, d, x) : null);
        return { ...g, ageDays: d, pWeight: pc('weight', g.weight), pLength: pc('length', g.length), pHead: pc('head', g.head) };
      });

    const logs = [...this.s.logs].sort((a, b) => b.at.localeCompare(a.at));
    const todays = logs.filter((l) => this.dayOf(l.at) === today);
    const meds: MedView[] = this.s.meds.map((m) => {
      const last = logs.find((l) => l.kind === 'remedio' && l.medId === m.id);
      return { ...m, lastAt: last?.at ?? null, nextAt: last ? new Date(Date.parse(last.at) + m.everyHours * 3_600_000).toISOString() : null };
    });

    return {
      profile: p,
      phase,
      myRole: this.roleOf(userId),
      gestation,
      age,
      agenda: this.s.agenda
        .map((a) => ({ ...a, daysLeft: daysBetween(today, a.date) }))
        .sort((a, b) => Number(a.done) - Number(b.done) || a.date.localeCompare(b.date) || (a.time ?? '').localeCompare(b.time ?? '')),
      questions: [...this.s.questions].sort((a, b) => Number(a.done) - Number(b.done) || b.at.localeCompare(a.at)),
      bag: this.s.bag,
      firstDays,
      vaccines,
      growth,
      logs: logs.slice(0, 200),
      today: {
        mamadas: todays.filter((l) => l.kind === 'mamada').length,
        fraldas: todays.filter((l) => l.kind === 'fralda').length,
        sonoMin: todays.filter((l) => l.kind === 'sono').reduce((t, l) => t + (l.value ?? 0), 0),
        lastMamada: logs.find((l) => l.kind === 'mamada') ?? null,
        lastFebre: logs.find((l) => l.kind === 'febre' && this.now().getTime() - Date.parse(l.at) < 3 * DAY) ?? null,
      },
      meds,
      milestones: [...this.s.milestones].sort((a, b) => b.date.localeCompare(a.date)),
      room: this.s.room,
      alerts: this.alerts,
      glucose: this.glucoseStatus(),
    };
  }

  // ----- Controle glicêmico -----
  get gluSettings(): GluSettings {
    return mergeGlu(this.s.gluSettings);
  }
  private userOf(role: Role) {
    return Object.entries(this.s.roles).find(([, r]) => r === role)?.[0];
  }
  glucoseStatus(): GlucoseStatus {
    const set = this.gluSettings;
    const today = this.today();
    const all = [...(this.s.glucose ?? [])].sort((a, b) => b.at.localeCompare(a.at)).map((g) => view(g, set));
    const todays = all.filter((g) => this.dayOf(g.at) === today);
    const from = addDays(today, -6);
    return {
      settings: set,
      today: GLU_MAIN.map((m) => {
        const entry = todays.find((g) => g.moment === m) ?? null;
        const r = set.reminders[m];
        return { moment: m, label: view({ id: '', at: '', value: 0, moment: m, note: null, source: 'digitado', by: null }, set).label, entry, remindAt: !entry && r.on ? r.at : null };
      }),
      entries: all.filter((g) => this.dayOf(g.at) >= addDays(today, -89)),
      week: stats(all.filter((g) => this.dayOf(g.at) >= from), 7),
    };
  }
  addGlucose(b: { at?: string | null; value: number; moment: GluMoment; note: string | null; source: 'foto' | 'digitado' }, userId?: string | null) {
    const at = b.at ? new Date(b.at) : this.now();
    if (Number.isNaN(at.getTime()) || at.getTime() > this.now().getTime() + 5 * 60_000) throw badRequest('Horário inválido.');
    const g: Glucose = { id: newId(), at: at.toISOString(), value: Math.round(b.value), moment: b.moment, note: b.note, source: b.source, by: this.who(userId) };
    (this.s.glucose ??= []).push(g);
    if (this.s.glucose.length > 3000) this.s.glucose = this.s.glucose.slice(-3000);
    const v = view(g, this.gluSettings);
    // Passou da meta: avisa o papai (se ela ligou) — nunca quem acabou de registrar
    if (v.high && this.gluSettings.notifyPapai) {
      const papai = this.userOf('papai');
      if (papai && papai !== userId) this.notify('Glicemia acima da meta', `${gluText(v)} (meta ${v.limit}).${g.by ? ` Registrado por ${g.by}.` : ''}`, `luiza-glicemia-${g.id}`, papai);
    }
    this.save();
    return { item: v, status: this.status(userId) };
  }
  updateGlucose(id: string, b: { at?: string | null; value?: number; moment?: GluMoment; note?: string | null }, userId?: string | null) {
    const g = (this.s.glucose ?? []).find((x) => x.id === id);
    if (!g) throw notFound('Medida não encontrada.');
    if (b.at) {
      const at = new Date(b.at);
      if (Number.isNaN(at.getTime()) || at.getTime() > this.now().getTime() + 5 * 60_000) throw badRequest('Horário inválido.');
      g.at = at.toISOString();
    }
    if (b.value !== undefined) g.value = Math.round(b.value);
    if (b.moment !== undefined) g.moment = b.moment;
    if (b.note !== undefined) g.note = b.note;
    this.save();
    return this.status(userId);
  }
  setGluSettings(b: Partial<Omit<GluSettings, 'reminders'>> & { reminders?: Partial<GluSettings['reminders']> }, userId?: string | null) {
    const cur = this.gluSettings;
    this.s.gluSettings = { ...cur, ...b, reminders: { ...cur.reminders, ...b.reminders } };
    this.save();
    return this.status(userId);
  }

  /** Curvas da OMS do nascimento até a idade atual (com folga), para o gráfico */
  curves(kind: GrowthKind) {
    const age = this.ageDays() ?? 0;
    const max = Math.min(1095, Math.max(183, Math.ceil((age + 45) / 30.44) * 30));
    return curves(kind, max);
  }

  // ----- Cadastro -----
  setProfile(b: { name?: string; due?: string | null; lunaAccess?: boolean }, userId?: string | null) {
    if (b.due !== undefined && b.due !== null && !DATE_RE.test(b.due)) throw badRequest('Data inválida.');
    if (b.name !== undefined) this.s.profile.name = b.name;
    if (b.due !== undefined) this.s.profile.due = b.due;
    if (b.lunaAccess !== undefined) this.s.profile.lunaAccess = b.lunaAccess;
    this.save();
    return this.status(userId);
  }
  /** Peso e tamanho do ultrassom (null apaga) */
  setEstimate(e: Estimate | null, userId?: string | null) {
    if (e) {
      if (!DATE_RE.test(e.date) || e.date > addDays(this.today(), 1)) throw badRequest('Data inválida.');
      if (e.weight == null && e.length == null) throw badRequest('Informe o peso ou o tamanho.');
    }
    this.s.profile.estimate = e;
    this.save();
    return this.status(userId);
  }
  /** Nasceu! Guarda os dados e o primeiro ponto do crescimento */
  setBirth(b: Birth | null, userId?: string | null) {
    if (b) {
      if (!DATE_RE.test(b.date) || b.date > addDays(this.today(), 1)) throw badRequest('Data inválida.');
      this.s.profile.birth = b;
      this.s.growth = this.s.growth.filter((g) => g.id !== 'nascimento');
      if (b.weight || b.length || b.head) this.s.growth.push({ id: 'nascimento', date: b.date, weight: b.weight, length: b.length, head: b.head, by: null });
    } else {
      this.s.profile.birth = null;
      this.s.growth = this.s.growth.filter((g) => g.id !== 'nascimento');
    }
    this.save();
    return this.status(userId);
  }

  // ----- Listas -----
  addAgenda(b: Omit<AgendaItem, 'id' | 'done' | 'by'>, userId?: string | null) {
    if (!DATE_RE.test(b.date)) throw badRequest('Data inválida.');
    const it: AgendaItem = { ...b, id: newId(), done: false, by: this.who(userId) };
    this.s.agenda.push(it);
    this.s.agenda = this.s.agenda.filter((a) => !a.done || daysBetween(a.date, this.today()) < 400);
    this.save();
    return { item: it, status: this.status(userId) };
  }
  updateAgenda(id: string, b: Partial<Omit<AgendaItem, 'id' | 'by'>>, userId?: string | null) {
    const it = this.s.agenda.find((a) => a.id === id);
    if (!it) throw notFound('Compromisso não encontrado.');
    if (b.date !== undefined && !DATE_RE.test(b.date)) throw badRequest('Data inválida.');
    Object.assign(it, b);
    this.save();
    return this.status(userId);
  }

  addQuestion(text: string, userId?: string | null) {
    const q: Question = { id: newId(), text, at: this.now().toISOString(), done: false, by: this.who(userId) };
    this.s.questions.push(q);
    // Respondidas há mais de 60 dias saem da lista
    this.s.questions = this.s.questions.filter((x) => !x.done || Date.parse(x.at) > this.now().getTime() - 60 * DAY);
    this.save();
    return { item: q, status: this.status(userId) };
  }
  addBag(group: BagGroup, text: string, userId?: string | null) {
    this.s.bag.push({ id: newId(), group, text, done: false, by: null });
    this.save();
    return this.status(userId);
  }
  toggle(col: 'questions' | 'bag' | 'agenda', id: string, done: boolean, userId?: string | null) {
    const it = (this.s[col] as { id: string; done: boolean; by: string | null }[]).find((x) => x.id === id);
    if (!it) throw notFound('Item não encontrado.');
    it.done = done;
    if (col === 'bag') it.by = done ? this.who(userId) : null;
    this.save();
    return this.status(userId);
  }
  setFirstDay(key: string, date: string | null, userId?: string | null) {
    if (!FIRST_DAYS.some((f) => f.key === key)) throw notFound('Item não encontrado.');
    if (date && !DATE_RE.test(date)) throw badRequest('Data inválida.');
    if (date) this.s.firstDone[key] = date;
    else delete this.s.firstDone[key];
    this.save();
    return this.status(userId);
  }

  addVaccine(b: { who: VaccineWho; name: string; ageDays: number | null; fromWeek: number | null; note: string | null }, userId?: string | null) {
    this.s.vaccines.push({ ...b, id: newId(), doneDate: null, by: null });
    this.save();
    return this.status(userId);
  }
  setVaccine(id: string, doneDate: string | null, userId?: string | null) {
    const v = this.s.vaccines.find((x) => x.id === id);
    if (!v) throw notFound('Vacina não encontrada.');
    if (doneDate && (!DATE_RE.test(doneDate) || doneDate > addDays(this.today(), 1))) throw badRequest('Data inválida.');
    v.doneDate = doneDate;
    v.by = doneDate ? this.who(userId) : null;
    this.save();
    return this.status(userId);
  }

  addGrowth(b: { date: string; weight: number | null; length: number | null; head: number | null }, userId?: string | null) {
    if (!DATE_RE.test(b.date) || b.date > addDays(this.today(), 1)) throw badRequest('Data inválida.');
    if (b.weight == null && b.length == null && b.head == null) throw badRequest('Informe o peso, a altura ou a cabeça.');
    const g: Growth = { ...b, id: newId(), by: this.who(userId) };
    this.s.growth.push(g);
    this.save();
    return { item: g, status: this.status(userId) };
  }

  /** Corrige uma medida (a do nascimento também atualiza os dados do nascimento) */
  updateGrowth(id: string, b: { date: string; weight: number | null; length: number | null; head: number | null }, userId?: string | null) {
    const g = this.s.growth.find((x) => x.id === id);
    if (!g) throw notFound('Medida não encontrada.');
    if (!DATE_RE.test(b.date) || b.date > addDays(this.today(), 1)) throw badRequest('Data inválida.');
    if (b.weight == null && b.length == null && b.head == null) throw badRequest('Informe o peso, a altura ou a cabeça.');
    const birth = this.s.profile.birth;
    Object.assign(g, id === 'nascimento' && birth ? { ...b, date: birth.date } : b);
    if (id === 'nascimento' && birth) this.s.profile.birth = { ...birth, weight: b.weight, length: b.length, head: b.head };
    this.save();
    return this.status(userId);
  }

  addLog(b: { kind: LogKind; at?: string | null; value: number | null; detail: string | null; medId?: string | null }, userId?: string | null) {
    const at = b.at ? new Date(b.at) : this.now();
    if (Number.isNaN(at.getTime()) || at.getTime() > this.now().getTime() + 5 * 60_000) throw badRequest('Horário inválido.');
    if (b.medId && !this.s.meds.some((m) => m.id === b.medId)) throw notFound('Remédio não encontrado.');
    const l: LogEntry = { id: newId(), kind: b.kind, at: at.toISOString(), value: b.value, detail: b.detail, medId: b.medId ?? null, by: this.who(userId) };
    this.s.logs.push(l);
    if (this.s.logs.length > 5000) this.s.logs = this.s.logs.slice(-5000);
    if (b.medId) delete this.s.sent[`med:${b.medId}`];
    this.save();
    return { item: l, status: this.status(userId) };
  }

  saveMed(b: { id?: string; name: string; dose: string | null; everyHours: number; until: string | null; active: boolean }, userId?: string | null) {
    if (b.until && !DATE_RE.test(b.until)) throw badRequest('Data inválida.');
    const old = b.id ? this.s.meds.find((m) => m.id === b.id) : undefined;
    if (b.id && !old) throw notFound('Remédio não encontrado.');
    if (old) Object.assign(old, { ...b, id: old.id });
    else this.s.meds.push({ ...b, id: newId() });
    this.save();
    return this.status(userId);
  }

  addMilestone(b: { date: string; text: string }, userId?: string | null) {
    if (!DATE_RE.test(b.date) || b.date > addDays(this.today(), 1)) throw badRequest('Data inválida.');
    this.s.milestones.push({ ...b, id: newId(), by: this.who(userId) });
    this.save();
    return this.status(userId);
  }

  /** true depois que a família escolheu (ou a Luna achou) o sensor do quarto: não procura de novo */
  get roomAuto() {
    return this.s.roomAuto === true;
  }
  get cameraAuto() {
    return this.s.cameraAuto === true;
  }
  /** Câmera do quarto (a mesma da tela Câmeras da Luna) */
  setCamera(camera: string | null, userId?: string | null) {
    this.s.room = { ...this.s.room, camera };
    this.s.cameraAuto = true;
    this.save();
    return this.status(userId);
  }
  setRoom(room: { temp: string | null; hum: string | null }, userId?: string | null) {
    this.s.room = { ...this.s.room, temp: room.temp, hum: room.hum };
    this.s.roomAuto = true;
    this.save();
    return this.status(userId);
  }

  remove(col: 'agenda' | 'questions' | 'bag' | 'vaccines' | 'growth' | 'logs' | 'meds' | 'milestones' | 'glucose', id: string, userId?: string | null) {
    const list = (this.s[col] ?? []) as { id: string }[];
    if (!list.some((x) => x.id === id)) throw notFound('Item não encontrado.');
    (this.s[col] as { id: string }[]) = list.filter((x) => x.id !== id);
    if (col === 'meds') this.s.logs = this.s.logs.map((l) => (l.medId === id ? { ...l, medId: null } : l));
    if (col === 'growth' && id === 'nascimento' && this.s.profile.birth) this.s.profile.birth = { ...this.s.profile.birth, weight: null, length: null, head: null };
    this.save();
    return this.status(userId);
  }

  // ----- Avisos -----
  /** Uma vez por dia, a partir das 9h: compromissos, vacinas, mala e primeiros dias */
  check() {
    const today = this.today();
    const st = this.status();
    const name = this.s.profile.name;
    const al = this.alerts;
    const hmNow = this.nowHm();
    const nowMs = this.now().getTime();
    let dirty = false;
    const once = (key: string, title: string, body: string, tag = key) => {
      if (this.s.sent[key]) return;
      this.s.sent[key] = today;
      dirty = true;
      this.notify(title, body, `luiza-${tag}`);
    };
    const qs = st.questions.filter((q) => !q.done).length;
    const qText = (kind: string) => (kind === 'consulta' && qs ? ` ${plural(qs, 'pergunta anotada', 'perguntas anotadas')}.` : '');

    // Consultas e exames: na véspera, na hora escolhida, e algumas horas antes
    if (al.consulta.on) {
      for (const a of st.agenda) {
        if (a.done || a.daysLeft < 0 || a.daysLeft > 1) continue;
        const where = a.place ? ` · ${a.place}` : '';
        if (al.consulta.dayBefore && a.daysLeft === 1 && hmNow >= al.consulta.dayBefore)
          once(`ag:${a.id}:${a.date}:vespera`, `${a.title} amanhã`, `${a.time ? `Às ${a.time}` : brDate(a.date)}${where}.${qText(a.kind)}`);
        if (a.daysLeft === 0) {
          if (al.consulta.hoursBefore && a.time) {
            const at = Date.parse(this.localIso(a.date, a.time));
            if (nowMs >= at - al.consulta.hoursBefore * 3_600_000 && nowMs < at) once(`ag:${a.id}:${a.date}:antes`, `${a.title} às ${a.time}`, `Daqui a ${plural(Math.max(1, Math.round((at - nowMs) / 3_600_000)), 'hora', 'horas')}${where}.${qText(a.kind)}`);
          } else if (hmNow >= al.daily.at) once(`ag:${a.id}:${a.date}:hoje`, `${a.title} hoje`, `${a.time ? `Às ${a.time}` : 'Hoje'}${where}.${qText(a.kind)}`);
        }
      }
    }

    // Uma vez por dia: vacinas, mala, primeiros dias
    // Só de dia (até as 21h): Luna ligada tarde da noite espera o dia seguinte, sem avisar de madrugada
    if (al.daily.on && this.s.lastRun !== today && hmNow >= al.daily.at && hmNow < '21:00') {
      this.s.lastRun = today;
      dirty = true;
      // Vacinas: UM aviso com todas as novas (antes era um por vacina, 4 de uma vez)
      const fresh = st.vaccines.filter((v) => (v.level === 'warn' || v.level === 'late') && !this.s.sent[v.who === 'mae' ? `vm:${v.id}` : `vb:${v.id}:${v.level}`]);
      for (const v of fresh) this.s.sent[v.who === 'mae' ? `vm:${v.id}` : `vb:${v.id}:${v.level}`] = today;
      const mae = fresh.filter((v) => v.who === 'mae');
      const bebe = fresh.filter((v) => v.who !== 'mae');
      if (mae.length === 1) this.notify(`Vacina da gestante: ${mae[0]!.name}`, `Já pode tomar (${mae[0]!.when}). Confira com a obstetra.`, 'luiza-vacina-mae');
      else if (mae.length) this.notify(`${mae.length} vacinas da gestante`, `Já pode tomar: ${mae.map((v) => v.name.replace(/\s*\(.*\)$/, '')).join(', ')}. Confira com a obstetra.`, 'luiza-vacina-mae');
      if (bebe.length === 1) {
        const v = bebe[0]!;
        this.notify(v.level === 'late' ? `Vacina atrasada: ${v.name}` : `Vacina da ${name}: ${v.name}`, `${v.when.charAt(0).toUpperCase()}${v.when.slice(1)}${v.dueDate ? ` (${brDate(v.dueDate)})` : ''}. Toque para marcar quando tomar.`, 'luiza-vacina');
      } else if (bebe.length) {
        const late = bebe.some((v) => v.level === 'late');
        this.notify(late ? `Vacinas da ${name} atrasadas` : `${bebe.length} vacinas da ${name}`, `${bebe.map((v) => v.name).join(', ')}. Toque para marcar quando tomar.`, 'luiza-vacina');
      }
      if (st.gestation && st.gestation.weeks >= 35) {
        const left = st.bag.filter((b) => !b.done).length;
        if (left) once(`mala:${st.gestation.weeks >= 37 ? 37 : 35}`, 'Mala da maternidade', `Faltam ${plural(left, 'item', 'itens')}. Faltam ${plural(st.gestation.daysLeft, 'dia')} para a data prevista.`);
      }
      for (const f of st.firstDays) if (f.level === 'warn' || f.level === 'late') once(`fd:${f.key}:${f.level}`, f.name, `${f.when.charAt(0).toUpperCase()}${f.when.slice(1)}${f.dueDate ? ` · até ${brDate(f.dueDate)}` : ''}.`);
      for (const [k, d] of Object.entries(this.s.sent)) if (!/^(med|medr|mam):/.test(k) && daysBetween(d, today) > 400) delete this.s.sent[k];
    }

    // Remédios: X minutos antes da dose e, se ninguém marcar “dei”, de novo depois
    if (al.remedio.on) {
      for (const m of st.meds) {
        if (!m.active || !m.nextAt || (m.until && m.until < today)) continue;
        const due = Date.parse(m.nextAt);
        if (nowMs >= due - al.remedio.minutesBefore * 60_000 && this.s.sent[`med:${m.id}`] !== m.nextAt) {
          this.s.sent[`med:${m.id}`] = m.nextAt;
          dirty = true;
          const before = due - nowMs > 60_000;
          this.notify(before ? `${m.name} às ${this.timeOf(m.nextAt)}` : `Hora do ${m.name}`, `${m.dose ? `${m.dose} · ` : ''}última dose às ${this.timeOf(m.lastAt!)}. Toque em “dei” quando der.`, `luiza-med-${m.id}`);
        } else if (al.remedio.repeatMin && nowMs >= due + al.remedio.repeatMin * 60_000 && nowMs < due + 3 * 3_600_000 && this.s.sent[`medr:${m.id}`] !== m.nextAt) {
          this.s.sent[`medr:${m.id}`] = m.nextAt;
          dirty = true;
          this.notify(`Ainda falta o ${m.name}`, `Era às ${this.timeOf(m.nextAt)} e ninguém marcou “dei”.`, `luiza-med-${m.id}`);
        }
      }
    }

    // Alimentação: passou X horas da última mamada (fora do horário de silêncio)
    if (al.mamada.on && st.phase === 'bebe') {
      const last = st.logs.find((l) => l.kind === 'mamada');
      const quiet = (() => {
        const { quietFrom: f, quietTo: t } = al.mamada;
        if (!f || !t) return false;
        return f <= t ? hmNow >= f && hmNow < t : hmNow >= f || hmNow < t;
      })();
      if (last && !quiet) {
        const due = Date.parse(last.at) + al.mamada.everyHours * 3_600_000;
        if (nowMs >= due && nowMs < due + 6 * 3_600_000 && this.s.sent['mam:last'] !== last.at) {
          this.s.sent['mam:last'] = last.at;
          dirty = true;
          const h = Math.floor((nowMs - Date.parse(last.at)) / 3_600_000);
          const mm = Math.round(((nowMs - Date.parse(last.at)) % 3_600_000) / 60_000);
          this.notify(`Hora de mamar?`, `A última mamada foi às ${this.timeOf(last.at)}${last.detail ? ` (${last.detail})` : ''}, faz ${h}h${mm ? String(mm).padStart(2, '0') : ''}.`, 'luiza-mamada');
        }
      }
    }
    // Glicemia: lembrete na hora escolhida, só para a mamãe, se a medida do momento ainda não foi registrada
    if (st.phase !== 'bebe' || (this.s.glucose ?? []).some((g) => nowMs - Date.parse(g.at) < 14 * DAY)) {
      const mamae = this.userOf('mamae');
      for (const slot of st.glucose.today) {
        if (!slot.remindAt || hmNow < slot.remindAt || hmNow >= '23:30') continue;
        const key = `glu:${slot.moment}`;
        if (this.s.sent[key] === today) continue;
        // Só dentro de 2 horas do horário (Luna ligada mais tarde não manda lembrete velho)
        if (Date.parse(this.localIso(today, slot.remindAt)) < nowMs - 2 * 3_600_000) continue;
        this.s.sent[key] = today;
        dirty = true;
        const what = slot.moment === 'jejum' ? 'em jejum' : slot.label.charAt(0).toLowerCase() + slot.label.slice(1);
        this.notify('Hora de medir a glicemia', `Medida ${what}. Toque para registrar (foto do aparelho ou digitando).`, `luiza-glicemia-${slot.moment}`, mamae);
      }
    }
    if (dirty) this.save();
  }

  start() {
    this.stop();
    this.timer = setInterval(() => this.check(), 60_000);
    this.timer.unref?.();
    setTimeout(() => this.check(), 60_000).unref?.();
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Resumo curto para a Luna */
  summaryFor(st = this.status()) {
    const nextVac = st.vaccines.find((v) => v.level !== 'done' && (st.phase !== 'bebe' || v.who === 'bebe'));
    return {
      nome: st.profile.name,
      fase: st.phase,
      data_prevista: st.profile.due,
      gestacao: st.gestation ? `${st.gestation.weeks} semanas e ${st.gestation.days} dias · faltam ${st.gestation.daysLeft} dias` : undefined,
      ultrassom: st.gestation?.estimate ? { data: st.gestation.estimate.date, peso_kg: st.gestation.estimate.weight, tamanho_cm: st.gestation.estimate.length } : undefined,
      nascimento: st.profile.birth ?? undefined,
      idade: st.age?.text,
      proximos: st.agenda.filter((a) => !a.done && a.daysLeft >= 0).slice(0, 5).map((a) => ({ o_que: a.title, data: a.date, hora: a.time, onde: a.place })),
      perguntas_para_consulta: st.questions.filter((q) => !q.done).map((q) => q.text),
      mala: `${st.bag.filter((b) => b.done).length} de ${st.bag.length} itens`,
      mala_faltando: st.bag.filter((b) => !b.done).map((b) => b.text),
      vacinas: st.vaccines.map((v) => ({ vacina: v.name, de: v.who === 'mae' ? 'mãe' : 'bebê', situacao: v.level === 'done' ? 'tomada' : v.level === 'late' ? 'atrasada' : v.level === 'warn' ? 'já pode / chegando' : 'ainda não', quando: v.when, data: v.dueDate })),
      proxima_vacina: nextVac ? `${nextVac.name} (${nextVac.when})` : null,
      crescimento: st.growth.slice(-4).map((g) => ({ data: g.date, peso_kg: g.weight, altura_cm: g.length, cabeca_cm: g.head, percentil_peso: g.pWeight, percentil_altura: g.pLength })),
      hoje: st.phase === 'bebe' ? { mamadas: st.today.mamadas, fraldas: st.today.fraldas, sono_min: st.today.sonoMin, ultima_mamada: st.today.lastMamada?.at } : undefined,
      remedios: st.meds.filter((m) => m.active).map((m) => ({ remedio: m.name, dose: m.dose, a_cada_horas: m.everyHours, ultima: m.lastAt, proxima: m.nextAt })),
      ultimos_registros: st.logs.slice(0, 8).map((l) => ({ o_que: l.kind, quando: l.at, valor: l.value, detalhe: l.detail, por: l.by })),
      marcos: st.milestones.slice(0, 5).map((m) => ({ data: m.date, marco: m.text })),
      glicemia: (st.glucose.entries.length || st.phase === 'gestacao')
        ? {
            metas_mg_dl: { jejum: st.glucose.settings.fasting, apos_refeicao: st.glucose.settings.afterHours === 1 ? st.glucose.settings.after1h : st.glucose.settings.after2h, medir_apos_horas: st.glucose.settings.afterHours },
            hoje: st.glucose.today.map((t) => ({ momento: t.label, valor: t.entry?.value ?? null, hora: t.entry ? this.timeOf(t.entry.at) : null, acima_da_meta: t.entry?.high ?? null })),
            ultimos_7_dias: { medicoes: st.glucose.week.count, dentro_da_meta_pct: st.glucose.week.inTargetPct, media_jejum: st.glucose.week.avgFasting, media_apos_refeicao: st.glucose.week.avgAfter, acima_da_meta: st.glucose.week.aboveText },
            ultimas: st.glucose.entries.slice(0, 12).map((g) => ({ quando: g.at, valor: g.value, momento: g.label, acima_da_meta: g.high, comeu: g.note, por: g.by })),
          }
        : undefined,
      aviso: 'Informações de acompanhamento. Para dúvidas de saúde, oriente procurar o pediatra ou a obstetra.',
    };
  }
}
