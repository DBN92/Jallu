/**
 * Abastecimentos do carro: consumo (km/l) de tanque cheio a tanque cheio, gasto do mês, custo por km e
 * até quanto o etanol compensa. Funções puras (testadas sem servidor).
 */
export type FuelKind = 'gasolina' | 'etanol' | 'diesel' | 'gnv';
export const FUEL_KINDS: FuelKind[] = ['gasolina', 'etanol', 'diesel', 'gnv'];

export interface CarFuelRecord {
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
}
export interface CarFuelView extends CarFuelRecord {
  /** consumo do tanque que este abastecimento fechou */
  kmL: number | null;
}
export interface CarFuelStats {
  fills: CarFuelView[];
  avgKmL: number | null;
  lastKmL: number | null;
  monthCost: number;
  costPerKm: number | null;
  ethanolMax: number | null;
  ethanolRatio: number;
  /** consumo médio de cada combustível (últimos 5 tanques de cada) e quantos tanques entraram na conta */
  gasKmL: number | null;
  ethKmL: number | null;
  gasTanks: number;
  ethTanks: number;
  /** litros de um tanque cheio típico (média dos últimos abastecimentos completos) */
  tankL: number | null;
  lastGasPrice: number | null;
  lastEthPrice: number | null;
}

export interface FuelCompare {
  winner: 'etanol' | 'gasolina' | 'empate';
  /** true = pelo consumo real dos dois combustíveis; false = regra dos 70% (ou estimado) */
  real: boolean;
  ratio: number;
  ethanolMax: number;
  gasPerKm: number | null;
  ethPerKm: number | null;
  /** quanto economiza num tanque do combustível vencedor (R$) */
  saving: number | null;
  tankL: number | null;
}

/**
 * Etanol ou gasolina com os preços da bomba. O etanol rende `ratio` da gasolina (consumo real do carro
 * quando há tanques dos dois; senão 70%). Diferença menor que 2% é empate.
 */
export function compareFuel(st: Pick<CarFuelStats, 'gasKmL' | 'ethKmL' | 'ethanolRatio' | 'tankL'>, gas: number, eth: number): FuelCompare {
  const ratio = st.ethanolRatio;
  const real = st.gasKmL != null && st.ethKmL != null;
  const gK = st.gasKmL;
  const gasPerKm = gK ? gas / gK : null;
  const ethPerKm = gK ? eth / (gK * ratio) : null;
  const ethEq = eth / ratio; // preço do etanol “em litros de gasolina”
  const diff = (ethEq - gas) / gas;
  const winner = Math.abs(diff) < 0.02 ? 'empate' : diff < 0 ? 'etanol' : 'gasolina';
  let saving: number | null = null;
  if (winner !== 'empate' && gasPerKm != null && ethPerKm != null && st.tankL) {
    const km = st.tankL * (winner === 'etanol' ? gK! * ratio : gK!);
    saving = Math.round(km * Math.abs(gasPerKm - ethPerKm));
  }
  return { winner, real, ratio, ethanolMax: r2(gas * ratio), gasPerKm: gasPerKm != null ? r2(gasPerKm) : null, ethPerKm: ethPerKm != null ? r2(ethPerKm) : null, saving, tankL: st.tankL };
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;
const r3 = (n: number) => Math.round(n * 1000) / 1000;

interface Tank {
  closeId: string;
  fuel: FuelKind;
  dist: number;
  liters: number;
  cost: number;
  kmL: number;
}

/**
 * Tanques fechados: entre dois abastecimentos de tanque cheio com km, o que entrou no meio (parciais e o
 * que fechou) é o que o carro gastou nesse trecho. Consumo fora de 3–40 km/l é erro de digitação: ignora.
 */
export function tanks(fills: CarFuelRecord[]): Tank[] {
  const asc = [...fills].sort((a, b) => a.date.localeCompare(b.date) || (a.km ?? 0) - (b.km ?? 0));
  const out: Tank[] = [];
  let open: { km: number; liters: number; cost: number; fuel: Map<FuelKind, number> } | null = null;
  for (const f of asc) {
    if (open) {
      // o que entra repõe o que o carro gastou no trecho
      open.liters += f.liters;
      open.cost += f.total;
      // e o que o carro queimou no trecho foi o que estava no tanque: o do início e os parciais do meio
      if (!f.full) open.fuel.set(f.fuel, (open.fuel.get(f.fuel) ?? 0) + f.liters);
    }
    if (!f.full) continue;
    if (f.km === null) {
      open = null; // tanque cheio sem km: não dá para medir este trecho nem o próximo começa medido
      continue;
    }
    if (open && f.km > open.km && open.liters > 0) {
      const dist = f.km - open.km;
      const kmL = dist / open.liters;
      // combustível do trecho = o que mais entrou (flex misturando conta como o majoritário)
      const fuel = [...open.fuel].sort((a, b) => b[1] - a[1])[0]![0];
      if (kmL >= 3 && kmL <= 40) out.push({ closeId: f.id, fuel, dist, liters: open.liters, cost: open.cost, kmL });
    }
    open = { km: f.km, liters: 0, cost: 0, fuel: new Map([[f.fuel, f.liters]]) };
  }
  return out;
}

export function fuelStats(fills: CarFuelRecord[], today: string): CarFuelStats {
  const ts = tanks(fills);
  const byId = new Map(ts.map((t) => [t.closeId, t]));
  const recent = ts.slice(-5);
  const sum = (k: 'dist' | 'liters' | 'cost', list = recent) => list.reduce((s, t) => s + t[k], 0);
  const avg = (list: Tank[]) => (list.length ? sum('dist', list) / sum('liters', list) : null);
  const gasKmL = avg(ts.filter((t) => t.fuel === 'gasolina').slice(-5));
  const ethKmL = avg(ts.filter((t) => t.fuel === 'etanol').slice(-5));
  // Regra dos 70%, ou o seu carro: etanol compensa enquanto o preço por km for menor
  const ratio = gasKmL && ethKmL ? Math.min(0.85, Math.max(0.6, ethKmL / gasKmL)) : 0.7;
  const desc = [...fills].sort((a, b) => b.date.localeCompare(a.date) || (b.km ?? 0) - (a.km ?? 0));
  const lastGas = desc.find((f) => f.fuel === 'gasolina');
  const lastEth = desc.find((f) => f.fuel === 'etanol');
  const fullL = desc.filter((f) => f.full).slice(0, 5);
  const month = today.slice(0, 7);
  return {
    fills: desc.slice(0, 60).map((f) => ({ ...f, kmL: byId.has(f.id) ? r1(byId.get(f.id)!.kmL) : null })),
    avgKmL: recent.length ? r1(avg(recent)!) : null,
    lastKmL: ts.length ? r1(ts[ts.length - 1]!.kmL) : null,
    monthCost: r2(fills.filter((f) => f.date.startsWith(month)).reduce((s, f) => s + f.total, 0)),
    costPerKm: recent.length ? r2(sum('cost') / sum('dist')) : null,
    ethanolMax: lastGas ? r2(lastGas.price * ratio) : null,
    ethanolRatio: r2(ratio),
    gasKmL: gasKmL ? r1(gasKmL) : null,
    ethKmL: ethKmL ? r1(ethKmL) : null,
    gasTanks: Math.min(5, ts.filter((t) => t.fuel === 'gasolina').length),
    ethTanks: Math.min(5, ts.filter((t) => t.fuel === 'etanol').length),
    tankL: fullL.length ? Math.round(fullL.reduce((a, f) => a + f.liters, 0) / fullL.length) : null,
    lastGasPrice: lastGas?.price ?? null,
    lastEthPrice: lastEth?.price ?? null,
  };
}

/** Completa o terceiro valor (litros, total, preço) a partir dos outros dois */
export function completeFill(b: { liters: number | null; total: number | null; price: number | null }) {
  let { liters, total, price } = b;
  if (liters && price && !total) total = r2(liters * price);
  if (total && price && !liters) liters = r3(total / price);
  if (liters && total) price = r3(total / liters);
  return { liters, total, price };
}

/**
 * Números lidos da foto do visor (como o modelo respondeu) → valores conferidos. Aceita “248,00”,
 * “R$ 6,29” ou número. Se os três não batem entre si (litros × preço ≠ total), fica com total e litros,
 * que são os maiores no visor, e o preço sai da conta.
 */
export function cleanRead(raw: Record<string, unknown>): { liters: number | null; total: number | null; price: number | null; fuel: FuelKind | null } {
  const n = (v: unknown, min: number, max: number) => {
    let x: number | null = null;
    if (typeof v === 'number') x = v;
    else if (typeof v === 'string') {
      const t = v.replace(/[^\d,.]/g, '');
      // “1.234,56” → 1234.56; “39,428” → 39.428; “39.428” (ponto decimal) → 39.428
      const s = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t;
      x = s ? Number(s) : null;
    }
    return x !== null && Number.isFinite(x) && x >= min && x <= max ? x : null;
  };
  let liters = n(raw.litros ?? raw.liters, 0.5, 300);
  let total = n(raw.total ?? raw.valor, 1, 5000);
  let price = n(raw.preco_litro ?? raw.price, 1, 20);
  if (liters && total && price && Math.abs(liters * price - total) / total > 0.03) price = null;
  ({ liters, total, price } = completeFill({ liters, total, price }));
  const f = String(raw.combustivel ?? raw.fuel ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
  const fuel: FuelKind | null = /etanol|alcool/.test(f) ? 'etanol' : /diesel/.test(f) ? 'diesel' : /gnv|gas natural/.test(f) ? 'gnv' : /gasolina/.test(f) ? 'gasolina' : null;
  return { liters, total, price, fuel };
}
