import { useEffect, useState } from 'react';
import { api } from '../../services/api';
import type { Growth, GrowthKind } from '../../stores/luiza';

interface Curves {
  days: number[];
  p3: number[];
  p15: number[];
  p50: number[];
  p85: number[];
  p97: number[];
}
const cache = new Map<string, Curves>();
const UNIT: Record<GrowthKind, string> = { weight: 'kg', length: 'cm', head: 'cm' };
const FIELD = { weight: 'weight', length: 'length', head: 'head' } as const;

/** Curva da OMS (faixas de percentil 3–97 e 15–85, mediana tracejada) com os pontos da Luiza */
export function GrowthChart({ kind, growth, name, version }: { kind: GrowthKind; growth: Growth[]; name: string; version: number }) {
  const [c, setC] = useState<Curves | null>(cache.get(`${kind}:${version}`) ?? null);
  useEffect(() => {
    const k = `${kind}:${version}`;
    if (cache.has(k)) return setC(cache.get(k)!);
    let off = false;
    void api<Curves>(`/api/luiza/curves/${kind}`)
      .then((r) => {
        cache.set(k, r);
        if (!off) setC(r);
      })
      .catch(() => undefined);
    return () => {
      off = true;
    };
  }, [kind, version]);
  const pts = growth.filter((g) => g.ageDays != null && g[FIELD[kind]] != null).map((g) => [g.ageDays!, g[FIELD[kind]]!] as const);
  if (!c) return <div className="lz-chart" />;
  const W = 340;
  const H = 190;
  const maxD = c.days[c.days.length - 1]!;
  const vals = [...c.p3, ...c.p97, ...pts.map((p) => p[1])];
  const step = kind === 'weight' ? 2 : 5;
  const lo = Math.floor(Math.min(...vals) / step) * step;
  const hi = Math.ceil(Math.max(...vals) / step) * step;
  const x = (d: number) => 34 + (d / maxD) * (W - 44);
  const y = (v: number) => H - 22 - ((v - lo) / (hi - lo)) * (H - 34);
  const line = (a: number[]) => a.map((v, i) => `${i ? 'L' : 'M'}${x(c.days[i]!).toFixed(1)},${y(v).toFixed(1)}`).join('');
  const band = (a: number[], b: number[]) => line(b) + a.map((_, i) => `L${x(c.days[a.length - 1 - i]!).toFixed(1)},${y(a[a.length - 1 - i]!).toFixed(1)}`).join('') + 'Z';
  const months = Math.round(maxD / 30.44);
  const mStep = months <= 8 ? 1 : months <= 14 ? 2 : 6;
  const ticks: number[] = [];
  for (let v = lo; v <= hi; v += step) ticks.push(v);
  return (
    <>
      <svg className="lz-chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`Curva de ${kind === 'weight' ? 'peso' : kind === 'length' ? 'altura' : 'cabeça'}`}>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={34} x2={W - 10} y1={y(v)} y2={y(v)} stroke="rgba(125,211,252,.08)" />
            <text x={2} y={y(v) + 4} fontSize={10} fill="rgba(148,163,184,.8)">
              {v}
              {UNIT[kind]}
            </text>
          </g>
        ))}
        {Array.from({ length: Math.floor(months / mStep) + 1 }, (_, i) => i * mStep).map((m) => (
          <text key={m} x={x(m * 30.44) - 5} y={H - 6} fontSize={10} fill="rgba(148,163,184,.8)">
            {m}m
          </text>
        ))}
        <path d={band(c.p3, c.p97)} fill="rgba(56,189,248,.07)" />
        <path d={band(c.p15, c.p85)} fill="rgba(56,189,248,.09)" />
        <path d={line(c.p50)} stroke="rgba(165,243,252,.45)" strokeDasharray="4 4" fill="none" />
        {pts.length > 1 && <path d={pts.map(([d, v], i) => `${i ? 'L' : 'M'}${x(d)},${y(v)}`).join('')} stroke="#a5f3fc" strokeWidth={2.2} fill="none" style={{ filter: 'drop-shadow(0 0 5px rgba(56,189,248,.8))' }} />}
        {pts.map(([d, v]) => (
          <circle key={`${d}-${v}`} cx={x(d)} cy={y(v)} r={3.2} fill="#070b14" stroke="#a5f3fc" strokeWidth={1.8} />
        ))}
      </svg>
      <div className="lz-legend">
        <span>
          <i />
          {name}
        </span>
        <span>
          <i style={{ background: 'rgba(165,243,252,.45)' }} />
          média (p50)
        </span>
        <span>
          <i style={{ background: 'rgba(56,189,248,.25)', height: 8 }} />
          faixa normal da OMS
        </span>
      </div>
    </>
  );
}
