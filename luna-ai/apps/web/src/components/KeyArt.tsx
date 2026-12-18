import { useEffect, useRef, useState } from 'react';
import type { DeviceDto } from '@luna/shared/types';
import { XmasArt, xmasKind } from './XmasArt';

/** Desenho de cada aparelho no botão do Painel: anima uma vez ao ligar/desligar e depois fica parado. */
export type DvKind = 'light' | 'led' | 'fan' | 'tv' | 'coffee' | 'climate' | 'outlet';

const plain = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export function dvKind(d: Pick<DeviceDto, 'entityId' | 'name' | 'category'>): DvKind {
  const n = plain(d.name);
  const domain = d.entityId.split('.')[0];
  if (domain === 'fan' || /\bventilador\b/.test(n)) return 'fan';
  if (domain === 'media_player' || /\b(tv|televisao|televisor)\b/.test(n)) {
    if (!/\b(led|fita)\b/.test(n)) return 'tv';
  }
  if (domain === 'light' || d.category === 'lighting') return /\b(led|fita)\b/.test(n) ? 'led' : 'light';
  if (/\b(cafe|cafeteira|chaleira)\b/.test(n)) return 'coffee';
  if (domain === 'climate' || d.category === 'climate' || /\b(ar|ar-condicionado|condicionado|aquecedor)\b/.test(n)) return 'climate';
  return 'outlet';
}

/** 'on' por ~2,8 s depois de ligar, 'off' por ~1,4 s depois de desligar; nada ao abrir a tela. */
export function useFlip(on: boolean): 'on' | 'off' | null {
  const prev = useRef(on);
  const [flip, setFlip] = useState<'on' | 'off' | null>(null);
  useEffect(() => {
    if (prev.current === on) return;
    prev.current = on;
    setFlip(on ? 'on' : 'off');
    const t = setTimeout(() => setFlip(null), on ? 2800 : 1400);
    return () => clearTimeout(t);
  }, [on]);
  return flip;
}

const COL = ['#f87171', '#fcd34d', '#4ade80', '#60a5fa', '#c084fc', '#f472b6', '#38bdf8'];
type V = React.CSSProperties & Record<`--${string}`, string | number>;

function rays() {
  const out = [];
  for (const i of [0, 1, 2, 3, 5, 6, 7]) {
    const a = ((i * 45 - 90) * Math.PI) / 180;
    out.push(
      <line key={i} className="dv-ray" style={{ '--i': i } as V}
        x1={(30 + Math.cos(a) * 21).toFixed(1)} y1={(27 + Math.sin(a) * 21).toFixed(1)}
        x2={(30 + Math.cos(a) * 26).toFixed(1)} y2={(27 + Math.sin(a) * 26).toFixed(1)} />,
    );
  }
  return out;
}

function Drawing({ kind }: { kind: DvKind }) {
  switch (kind) {
    case 'light':
      return (
        <>
          <circle className="dv-halo" cx={30} cy={27} r={19} />
          {rays()}
          <path className="dv-glass" d="M30 12a15 15 0 0 0-8.5 27.4V45h17v-5.6A15 15 0 0 0 30 12z" />
          <path className="dv-fil" d="M26.5 40 v-7 q3.5-5 7 0 v7" />
          <rect className="dv-base" x={22.5} y={47} width={15} height={3.4} rx={1.7} />
          <rect className="dv-base" x={24.5} y={52} width={11} height={3.4} rx={1.7} />
        </>
      );
    case 'led':
      return (
        <>
          <path className="xm-wire" d="M4 36 C14 26, 22 46, 30 36 S46 26, 56 38" />
          {COL.map((c, i) => {
            const y = (36 + Math.sin(i * 1.1) * 7).toFixed(1);
            return (
              <g key={i} className="xl" style={{ '--d': i, '--r': 6 - i, '--c': c } as V}>
                <circle className="xh" cx={6 + i * 8} cy={y} r={4.2} />
                <circle className="xb" cx={6 + i * 8} cy={y} r={2} />
              </g>
            );
          })}
        </>
      );
    case 'fan':
      return (
        <>
          <g className="dv-wind">
            <path d="M47 20 q6 3 0 7" />
            <path d="M51 30 q6 4 0 9" />
            <path d="M47 43 q6 3 0 7" />
          </g>
          <circle className="dv-ring" cx={26} cy={34} r={19} />
          <g className="dv-blades">
            {[0, 120, 240].map((a) => <path key={a} transform={`rotate(${a} 26 34)`} d="M26 34c-2-11 0-19 6-19 5 0 5 9-6 19z" />)}
          </g>
          <circle className="dv-hub" cx={26} cy={34} r={3} />
          <path className="dv-base" d="M22 53h8l2 8h-12z" />
        </>
      );
    case 'tv':
      return (
        <>
          <rect className="dv-frame" x={4} y={16} width={52} height={34} rx={4} />
          <g className="dv-screen">
            <rect x={7.5} y={19.5} width={45} height={27} rx={2} />
            <path className="dv-pic" d="M8 44 L22 32 L31 39 L38 34 L52 44 Z" />
            <circle className="dv-sun" cx={42} cy={27} r={3.4} />
          </g>
          <path className="dv-base" d="M24 56h12M30 50v6" />
          <circle className="dv-led" cx={51} cy={48} r={0.9} />
        </>
      );
    case 'coffee':
      return (
        <>
          <g className="dv-steam">
            {[22, 30, 38].map((x, i) => <path key={x} style={{ '--i': i } as V} d={`M${x} ${i === 1 ? 26 : 28} c-4-5 4-8 0-13`} />)}
          </g>
          <path className="dv-cup" d="M14 33h32v12a12 12 0 0 1-12 12h-8a12 12 0 0 1-12-12z" />
          <path className="dv-handle" d="M46 37h3a5 5 0 0 1 0 10h-4" />
          <path className="dv-coffee" d="M16.5 36h27" />
          <path className="dv-base" d="M10 61h40" />
        </>
      );
    case 'climate':
      return (
        <>
          <rect className="dv-frame" x={4} y={14} width={52} height={20} rx={5} />
          <path className="dv-flap" d="M10 29h40" />
          <circle className="dv-led" cx={49} cy={21} r={1} />
          <g className="dv-air">
            {[14, 24, 34, 44].map((x, i) => <path key={x} style={{ '--i': i } as V} d={`M${x} 38 q-3 6 0 12 q3 6 0 12`} />)}
          </g>
        </>
      );
    default:
      return (
        <>
          <rect className="dv-frame" x={14} y={10} width={32} height={32} rx={8} />
          <circle className="dv-hole" cx={24.5} cy={26} r={2.6} />
          <circle className="dv-hole" cx={35.5} cy={26} r={2.6} />
          <path className="dv-cable" d="M30 42 v8 q0 8 -10 8 h-12" />
          <path className="dv-spark" d="M30 42 v8 q0 8 -10 8 h-12" />
          <path className="dv-bolt" d="M32 13 l-6 8 h5 l-3 7 7-9 h-5 z" />
        </>
      );
  }
}

export function KeyArt({ device, on }: { device: DeviceDto; on: boolean }) {
  const xm = xmasKind(device.name);
  const kind = dvKind(device);
  const flip = useFlip(on);
  if (xm) return <XmasArt kind={xm} on={on} />;
  return (
    <span className={`xm-art dv-art dv-${kind}${flip ? ` just-${flip}` : ''}`} aria-hidden="true">
      <svg viewBox="0 0 60 72">
        <Drawing kind={kind} />
      </svg>
    </span>
  );
}
