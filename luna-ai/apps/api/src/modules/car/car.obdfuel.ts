// Combustível pela ponte do carro. O tablet só vê o carro na garagem: cada leitura com o carro ligado
// guarda o nível do tanque e a distância informada pelo carro (hodômetro ou “rodado desde que apagaram
// os códigos”). Entre uma leitura e a seguinte: quanto andou e quanto baixou o tanque.
// O medidor do tanque é impreciso; somando trechos seguidos (sem abastecer no meio) os erros se
// cancelam e só sobram os das pontas, por isso a média só aparece depois de ~100 km.

export interface ObdFuelPoint {
  at: string;
  /** Distância informada pelo carro (km) */
  km: number;
  /** De onde veio a distância: hodômetro ou contador desde que apagaram os códigos */
  src: "odo" | "clr";
  /** Nível do tanque (0–100 %) */
  fuel: number;
}

export interface ObdFuelSummary {
  /** O carro informa o nível do tanque: true/false; null = ainda não sabemos */
  supported: boolean | null;
  /** Última leitura do tanque */
  now: {
    at: string;
    pct: number;
    liters: number | null;
    rangeKm: number | null;
    calc?: { from: string; km: number };
  } | null;
  /** Capacidade usada na conta (litros) e se é estimada pelos abastecimentos */
  tankL: number | null;
  tankEstimated: boolean;
  lastTrip: {
    at: string;
    km: number;
    liters: number | null;
    cost: number | null;
  } | null;
  /** Média medida pela ponte (km/L) e quantos km entraram na conta */
  avg: { kmL: number | null; km: number };
  /** Gasto de combustível no mês: medido rodando (ponte) ou, sem dados dela, pelos abastecimentos */
  month: {
    cost: number;
    km: number | null;
    via: "ponte" | "abastecimentos";
  } | null;
}

/** Abastecimento (o que a conta do tanque calculado precisa) */
export interface FillLite {
  date: string;
  km: number | null;
  liters: number;
  full: boolean;
}

/**
 * Carro que não informa o nível: parte do último tanque cheio com km anotado, soma os abastecimentos
 * seguintes e desconta os km rodados pelo consumo médio. Devolve null sem dados para a conta.
 */
export function estimateTank(
  fills: FillLite[],
  carKm: number,
  tankL: number | null,
  kmL: number | null,
) {
  if (!tankL || !kmL || kmL <= 0) return null;
  const list = fills
    .filter((f) => f.km != null)
    .sort((a, b) => a.km! - b.km! || a.date.localeCompare(b.date));
  let i = list.length - 1;
  while (i >= 0 && !list[i]!.full) i--;
  if (i < 0) return null;
  const start = list[i]!;
  let liters = tankL;
  let km = start.km!;
  for (const f of list.slice(i + 1)) {
    liters = Math.min(
      tankL,
      Math.max(0, liters - (f.km! - km) / kmL) + f.liters,
    );
    km = f.km!;
  }
  if (carKm < km) return null;
  liters = Math.max(0, liters - (carKm - km) / kmL);
  return {
    pct: r1((liters / tankL) * 100),
    liters: r1(liters),
    from: start.date,
    km: carKm - start.km!,
  };
}

/** Subida maior que isso entre duas leituras = abasteceu no meio (o trecho não entra na média) */
const REFUEL_PCT = 3;
const AVG_KM = 100;
const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;

/** Guarda a leitura nova. Mesmo km da anterior (carro parado): atualiza em vez de repetir. */
export function addFuelPoint(
  log: ObdFuelPoint[],
  p: ObdFuelPoint,
  max = 400,
): ObdFuelPoint[] {
  const last = log[log.length - 1];
  const out =
    last && last.src === p.src && last.km === p.km
      ? [...log.slice(0, -1), p]
      : [...log, p];
  return out.slice(-max);
}

interface Leg {
  from: ObdFuelPoint;
  to: ObdFuelPoint;
  km: number;
  /** Quanto baixou (%): pode dar um pouco negativo pelo erro do medidor; null = abasteceu no meio */
  pct: number | null;
}

function legs(log: ObdFuelPoint[]): Leg[] {
  const out: Leg[] = [];
  for (let i = 1; i < log.length; i++) {
    const a = log[i - 1]!;
    const b = log[i]!;
    const km = b.km - a.km;
    if (a.src !== b.src || km < 0 || km > 2000) continue; // trocou a fonte ou apagaram os códigos
    const pct = a.fuel - b.fuel;
    out.push({ from: a, to: b, km, pct: pct < -REFUEL_PCT ? null : pct });
  }
  return out;
}

export function obdFuelSummary(opts: {
  log: ObdFuelPoint[];
  supported: boolean | null;
  tankL: number | null;
  tankEstimate: number | null;
  /** Preço do litro no último abastecimento */
  price: number | null;
  /** Média pelos abastecimentos (para a autonomia enquanto a ponte junta dados) */
  fillsKmL: number | null;
  fillsMonthCost: number;
  /** "2026-12" */
  month: string;
  /** Último nível lido, mesmo sem distância (carro sem hodômetro nem km desde a limpeza) */
  latest?: { at: string; fuel: number } | null;
  /** Tanque calculado (carro que não informa o nível) e quando o km foi atualizado */
  calc?: {
    pct: number;
    liters: number;
    from: string;
    km: number;
    at: string;
  } | null;
}): ObdFuelSummary {
  const { log, price } = opts;
  const tank = opts.tankL ?? opts.tankEstimate;
  const L = (pct: number) => (tank ? (pct * tank) / 100 : null);
  const all = legs(log);

  // Média: dos trechos mais novos para trás, até juntar AVG_KM (para no primeiro abastecimento no meio)
  let km = 0;
  let pct = 0;
  for (let i = all.length - 1; i >= 0 && km < AVG_KM * 3; i--) {
    const g = all[i]!;
    if (g.pct == null) {
      if (km >= AVG_KM) break;
      continue; // abasteceu: pula o trecho e continua juntando
    }
    km += g.km;
    pct += g.pct;
  }
  const liters = L(pct);
  const kmL =
    km >= AVG_KM &&
    liters &&
    liters > 0 &&
    km / liters >= 3 &&
    km / liters <= 30
      ? r1(km / liters)
      : null;

  const logLast = log[log.length - 1] ?? null;
  const last =
    opts.latest && (!logLast || opts.latest.at > logLast.at)
      ? opts.latest
      : logLast;
  const useKmL = kmL ?? opts.fillsKmL;
  const nowL = last ? L(last.fuel) : null;

  const trip = [...all].reverse().find((g) => g.km >= 1) ?? null;
  const tripL = trip && trip.pct != null ? L(Math.max(0, trip.pct)) : null;

  const monthLegs = all.filter(
    (g) => g.km >= 1 && g.to.at.slice(0, 7) === opts.month,
  );
  const monthL = monthLegs.reduce(
    (s, g) => s + (g.pct != null ? (L(Math.max(0, g.pct)) ?? 0) : 0),
    0,
  );
  const monthKm = monthLegs.reduce((s, g) => s + g.km, 0);
  const month =
    monthL > 0 && price
      ? { cost: r2(monthL * price), km: monthKm, via: "ponte" as const }
      : opts.fillsMonthCost > 0
        ? {
            cost: r2(opts.fillsMonthCost),
            km: null,
            via: "abastecimentos" as const,
          }
        : null;

  return {
    supported: last ? true : opts.supported,
    now: last
      ? {
          at: last.at,
          pct: last.fuel,
          liters: nowL != null ? r1(nowL) : null,
          rangeKm: nowL != null && useKmL ? Math.round(nowL * useKmL) : null,
        }
      : opts.calc
        ? {
            at: opts.calc.at,
            pct: opts.calc.pct,
            liters: opts.calc.liters,
            rangeKm: opts.fillsKmL
              ? Math.round(opts.calc.liters * opts.fillsKmL)
              : null,
            calc: { from: opts.calc.from, km: opts.calc.km },
          }
        : null,
    tankL: tank,
    tankEstimated: opts.tankL == null && tank != null,
    lastTrip: trip
      ? {
          at: trip.to.at,
          km: trip.km,
          liters: tripL != null ? r1(tripL) : null,
          cost: tripL != null && price ? r2(tripL * price) : null,
        }
      : null,
    avg: { kmL, km },
    month,
  };
}
