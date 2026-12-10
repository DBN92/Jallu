import { create } from 'zustand';
import { api, errorMessage } from '../services/api';

export type Role = 'mamae' | 'papai';
export type Level = 'ok' | 'warn' | 'late' | 'done';
export type BagGroup = 'luiza' | 'pais' | 'docs';
export type LogKind = 'mamada' | 'fralda' | 'sono' | 'remedio' | 'febre';
export type GrowthKind = 'weight' | 'length' | 'head';

export interface Birth {
  date: string;
  time: string | null;
  weight: number | null;
  length: number | null;
  head: number | null;
}
/** Peso (kg) e tamanho (cm) estimados no ultrassom */
export interface Estimate {
  date: string;
  weight: number | null;
  length: number | null;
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
  daysLeft: number;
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
  who: 'mae' | 'bebe';
  name: string;
  ageDays: number | null;
  fromWeek: number | null;
  note: string | null;
  doneDate: string | null;
  by: string | null;
  level: Level;
  dueDate: string | null;
  when: string;
}
export interface FirstDay {
  key: string;
  name: string;
  when: string;
  dueDate: string | null;
  done: string | null;
  level: Level;
}
export interface Growth {
  id: string;
  date: string;
  weight: number | null;
  length: number | null;
  head: number | null;
  by: string | null;
  ageDays: number | null;
  pWeight: number | null;
  pLength: number | null;
  pHead: number | null;
}
export interface LogEntry {
  id: string;
  kind: LogKind;
  at: string;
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
  lastAt: string | null;
  nextAt: string | null;
}
export interface Milestone {
  id: string;
  date: string;
  text: string;
  by: string | null;
}
export interface LuizaStatus {
  profile: { name: string; due: string | null; birth: Birth | null; lunaAccess: boolean; estimate?: Estimate | null };
  phase: 'gestacao' | 'bebe' | 'sem_data';
  myRole: Role | null;
  gestation: { weeks: number; days: number; daysLeft: number; pct: number; size: { kg: number; cm: number; like: string } | null; tip: string; estimate?: (Estimate & { weeks: number; days: number }) | null } | null;
  age: { days: number; text: string } | null;
  agenda: AgendaItem[];
  questions: Question[];
  bag: BagItem[];
  firstDays: FirstDay[];
  vaccines: Vaccine[];
  growth: Growth[];
  logs: LogEntry[];
  today: { mamadas: number; fraldas: number; sonoMin: number; lastMamada: LogEntry | null; lastFebre: LogEntry | null };
  meds: Med[];
  milestones: Milestone[];
  room: { temp: string | null; hum: string | null; camera?: string | null };
  alerts: Alerts;
  glucose?: GlucoseStatus;
}
/** Controle glicêmico (diabetes gestacional) */
export type GluMoment = 'jejum' | 'cafe' | 'almoco' | 'jantar' | 'dormir' | 'outro';
export type GluMain = 'jejum' | 'cafe' | 'almoco' | 'jantar';
export interface Glucose {
  id: string;
  at: string;
  value: number;
  moment: GluMoment;
  note: string | null;
  source: 'foto' | 'digitado';
  by: string | null;
  label: string;
  limit: number | null;
  high: boolean;
}
export interface GluSettings {
  fasting: number;
  after1h: number;
  after2h: number;
  afterHours: 1 | 2;
  reminders: Record<GluMain, { on: boolean; at: string }>;
  notifyPapai: boolean;
}
export interface GlucoseStatus {
  settings: GluSettings;
  today: { moment: GluMain; label: string; entry: Glucose | null; remindAt: string | null }[];
  entries: Glucose[];
  week: { days: number; count: number; inTargetPct: number | null; avgFasting: number | null; avgAfter: number | null; above: number; aboveText: string };
}
/** Avisos no celular e o tempo de cada um */
export interface Alerts {
  consulta: { on: boolean; dayBefore: string | null; hoursBefore: number | null };
  remedio: { on: boolean; minutesBefore: number; repeatMin: number };
  mamada: { on: boolean; everyHours: number; quietFrom: string | null; quietTo: string | null };
  daily: { on: boolean; at: string };
}
export interface Room {
  temp: number | null;
  hum: number | null;
  /** Câmera do quarto (entity_id da lista de câmeras da Luna) */
  camera?: string | null;
}

interface State {
  status: LuizaStatus | null;
  room: Room | null;
  error: string | null;
  load: () => Promise<void>;
  loadRoom: () => Promise<void>;
  set: (s: LuizaStatus) => void;
}

export const useLuiza = create<State>((set) => ({
  status: null,
  room: null,
  error: null,
  load: async () => {
    try {
      set({ status: await api<LuizaStatus>('/api/luiza'), error: null });
    } catch (e) {
      set({ error: errorMessage(e) });
    }
  },
  loadRoom: async () => {
    try {
      set({ room: await api<Room>('/api/luiza/room') });
    } catch {
      /* sem sensor: o cartão some */
    }
  },
  set: (s) => set({ status: s, error: null }),
}));

export const GROUP_NAME: Record<BagGroup, string> = { luiza: 'Luiza', pais: 'Mamãe e papai', docs: 'Documentos' };
export const brDay = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const WEEK = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
/** “27 de janeiro” */
export const longDay = (d: string) => `${Number(d.slice(8, 10))} de ${MONTHS[Number(d.slice(5, 7)) - 1]}`;
/** “sáb, 12 de dezembro” */
export const weekDay = (d: string) => `${WEEK[new Date(`${d}T12:00:00`).getDay()]}, ${longDay(d)}`;
export const monthShort = (d: string) => MONTHS[Number(d.slice(5, 7)) - 1]!.slice(0, 3);
export const inDays = (n: number) => (n === 0 ? 'hoje' : n === 1 ? 'amanhã' : n > 0 ? `${n} dias` : n === -1 ? 'ontem' : `há ${-n} dias`);
export const dec = (n: number | null | undefined, d = 1) => (n == null ? '–' : n.toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d }));
/** “09:00” → “9h”, “14:30” → “14h30” */
export const hm = (t: string) => `${Number(t.slice(0, 2))}h${t.slice(3, 5) === '00' ? '' : t.slice(3, 5)}`;
export const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
/** “há 1h40” */
export const ago = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  if (m < 1) return 'agora';
  if (m < 60) return `há ${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `há ${h}h${m % 60 ? String(m % 60).padStart(2, '0') : ''}`;
  return `há ${Math.round(h / 24)} d`;
};
export const pctText = (p: number | null) => (p == null ? null : p < 1 ? 'abaixo do percentil 1' : p > 99 ? 'acima do percentil 99' : `percentil ${Math.round(p)}`);
