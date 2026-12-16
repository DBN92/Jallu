import { create } from 'zustand';
import { api, errorMessage } from '../services/api';

export type CarIcon = 'droplet' | 'disc' | 'wrench' | 'brake' | 'battery' | 'shield' | 'file' | 'filter' | 'wind' | 'belt' | 'car';
export type CarLevel = 'ok' | 'warn' | 'late' | 'unknown';
export interface CarInfo {
  model: string;
  year: number | null;
  nickname: string | null;
  color: string | null;
  plateEnd: string | null;
  uf: string | null;
  insurer: string | null;
  tankL?: number | null;
  km: number;
  kmAt: string;
}
export interface CarItem {
  id: string;
  name: string;
  icon: CarIcon;
  mode: 'both' | 'km' | 'date';
  everyKm: number | null;
  everyMonths: number | null;
  lastKm: number | null;
  lastDate: string | null;
  dueDate: string | null;
  warnKm: number;
  warnDays: number;
  push: boolean;
  home: boolean;
  note: string | null;
  level: CarLevel;
  nextKm: number | null;
  kmLeft: number | null;
  nextDate: string | null;
  daysLeft: number | null;
  estDate: string | null;
  pct: number;
  due: string;
}
export interface CarRecord {
  id: string;
  date: string;
  km: number | null;
  itemIds: string[];
  names: string[];
  cost: number | null;
  place: string | null;
  note: string | null;
  photo: boolean;
}
export type FuelKind = 'gasolina' | 'etanol' | 'diesel' | 'gnv';
export interface CarFuel {
  id: string;
  date: string;
  km: number | null;
  liters: number;
  total: number;
  price: number;
  fuel: FuelKind;
  full: boolean;
  place: string | null;
  photo: boolean;
  /** consumo do tanque que este abastecimento fechou (tanque cheio até tanque cheio) */
  kmL: number | null;
}
export interface CarFuelStats {
  fills: CarFuel[];
  avgKmL: number | null;
  lastKmL: number | null;
  monthCost: number;
  costPerKm: number | null;
  /** até quanto o etanol compensa, pelo seu consumo (ou pela regra dos 70%) */
  ethanolMax: number | null;
  ethanolRatio: number;
  gasKmL?: number | null;
  ethKmL?: number | null;
  gasTanks?: number;
  ethTanks?: number;
  /** litros de um tanque cheio típico */
  tankL?: number | null;
  lastGasPrice?: number | null;
  lastEthPrice?: number | null;
}
export interface CarParked {
  lat: number;
  lon: number;
  acc: number | null;
  at: string;
  via: 'atalho' | 'app';
  distM: number | null;
  home: boolean;
}
export type BackSeatMode = 'auto' | 'on' | 'off';
/** Leitura do adaptador OBD2 (ponte do carro no tablet) */
export interface CarObd {
  at: string;
  name: string | null;
  adapter: string | null;
  rssi: number | null;
  battery: number | null;
  batteryEnd: number | null;
  ecu: boolean;
  running: boolean;
  protocol: string | null;
  mil: { on: boolean; count: number } | null;
  stored: string[];
  pending: string[];
  permanent: string[];
  coolant: number | null;
  sinceClear: number | null;
  withMil: number | null;
  odometer: number | null;
  fuel?: number | null;
  fuelSupported?: boolean | null;
  pids?: string[] | null;
}

/** Combustível pela ponte do carro (calculado no servidor) */
export interface CarObdFuel {
  supported: boolean | null;
  /** calc: o carro não informa o tanque; calculado desde o último tanque cheio (data, km rodados depois) */
  now: { at: string; pct: number; liters: number | null; rangeKm: number | null; calc?: { from: string; km: number } } | null;
  tankL: number | null;
  tankEstimated: boolean;
  lastTrip: { at: string; km: number; liters: number | null; cost: number | null } | null;
  avg: { kmL: number | null; km: number };
  month: { cost: number; km: number | null; via: 'ponte' | 'abastecimentos' } | null;
}
export interface CarStatus {
  car: CarInfo | null;
  kmPerMonth: number;
  items: CarItem[];
  services: CarRecord[];
  review: boolean;
  fuel?: CarFuelStats;
  parked?: CarParked | null;
  backSeat?: { mode: BackSeatMode; active: boolean };
  obd?: { last: CarObd | null; lastFull: CarObd | null; low: boolean; fuel?: CarObdFuel } | null;
  stats: { year: number; yearCost: number; perKm: number | null; byMonth: number[]; byKind: { name: string; cost: number }[] };
}

interface CarState {
  status: CarStatus | null;
  error: string | null;
  load: () => Promise<void>;
  set: (s: CarStatus) => void;
}

export const useCar = create<CarState>((set) => ({
  status: null,
  error: null,
  load: async () => {
    try {
      set({ status: await api<CarStatus>('/api/car'), error: null });
    } catch (err) {
      set({ error: errorMessage(err) });
    }
  },
  set: (s) => set({ status: s, error: null }),
}));

export const kmText = (n: number) => `${Math.round(n).toLocaleString('pt-BR')} km`;
export const brl = (v: number) => `R$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
/** Há quanto tempo o km foi atualizado (“hoje”, “há 3 dias”) */
export function sinceText(iso: string) {
  const d = Math.floor((Date.now() - Date.parse(iso)) / 86_400_000);
  return d <= 0 ? 'hoje' : d === 1 ? 'ontem' : `há ${d} dias`;
}

/** “Troca de óleo e filtro” → “óleo” (tela inicial) */
export function carShort(name: string) {
  const n = name.toLowerCase();
  if (n.includes('óleo')) return 'óleo';
  if (n.includes('seguro')) return 'seguro';
  if (n.includes('rodízio')) return 'rodízio';
  if (n.includes('ipva')) return 'IPVA';
  if (n.includes('revisão')) return 'revisão';
  if (n.includes('freio')) return 'freios';
  return n.length > 18 ? `${n.slice(0, 17)}…` : n;
}

export const FUELS: { id: FuelKind; name: string }[] = [
  { id: 'gasolina', name: 'Gasolina' },
  { id: 'etanol', name: 'Etanol' },
  { id: 'diesel', name: 'Diesel' },
  { id: 'gnv', name: 'GNV' },
];
export const fuelName = (f: FuelKind) => FUELS.find((x) => x.id === f)?.name ?? f;
/** 11.84 → "11,8" */
export const dec1 = (n: number) => n.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
