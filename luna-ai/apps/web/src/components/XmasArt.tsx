import { useEffect, useRef, useState } from 'react';

/** Árvore e cortina de Natal no botão do Painel: luzes coloridas e neve ao ligar. */
export type XmasKind = 'tree' | 'curtain';

export function xmasKind(name: string): XmasKind | null {
  const n = name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  if (/\b(arvore|pinheiro)\b/.test(n)) return 'tree';
  if (/cortina/.test(n) && /natal|luz|pisca|led/.test(n)) return 'curtain';
  return null;
}

const COL = ['#f87171', '#4ade80', '#fcd34d', '#60a5fa'];
const TREE_PTS = [[14, 58], [22, 60], [31, 61], [40, 59], [47, 55], [38, 50], [29, 50], [20, 48], [16, 44], [24, 41], [33, 40], [41, 37], [35, 32], [27, 30], [21, 27], [28, 23], [35, 20], [30, 15]];
const STRAND_X = [8, 15, 22, 29, 36, 43, 50];
const STRAND_LEN = [5, 6, 4, 6, 5, 6, 4];
const STRAND_ORDER = [3, 0, 5, 1, 6, 2, 4];

type V = React.CSSProperties & Record<`--${string}`, string | number>;

function Tree() {
  const n = TREE_PTS.length;
  return (
    <svg viewBox="0 0 60 72">
      <path className="xm-wood" d="M27 64h6v6h-6z" />
      <path className="xm-leaf" d="M30 8 L44 30 H38 L50 47 H43 L55 64 H5 L17 47 H10 L22 30 H16 Z" />
      <path className="xm-wire" d="M14 58 Q30 64 47 55 Q30 52 16 44 Q30 42 41 37 Q30 31 21 27 Q30 24 35 20 Q32 17 30 15" />
      {TREE_PTS.map(([x, y], i) => (
        <g key={i} className="xl" style={{ '--d': i, '--r': n - 1 - i, '--c': COL[i % 4] } as V}>
          <circle className="xh" cx={x} cy={y} r={4.6} />
          <circle className="xb" cx={x} cy={y} r={1.9} />
        </g>
      ))}
      <g className="xm-star" style={{ '--n': n } as V}>
        <circle className="xh" cx={30} cy={8} r={7} />
        <path d="M30 2.5l1.7 3.6 3.9.5-2.9 2.7.8 3.9L30 11.3l-3.5 1.9.8-3.9-2.9-2.7 3.9-.5z" />
      </g>
    </svg>
  );
}

function Curtain() {
  return (
    <svg viewBox="0 0 60 72">
      <path className="xm-wire" d="M5 8 H55" />
      {STRAND_X.map((x, s) => (
        <g key={s}>
          <path className="xm-wire" d={`M${x} 8 V${12 + STRAND_LEN[s] * 9}`} />
          {Array.from({ length: STRAND_LEN[s] }, (_, k) => (
            <g key={k} className="xl" style={{ '--s': STRAND_ORDER[s], '--k': k, '--rk': STRAND_LEN[s] - 1 - k, '--c': COL[(s + k) % 4] } as V}>
              <circle className="xh" cx={x} cy={14 + k * 9} r={4.2} />
              <circle className="xb" cx={x} cy={14 + k * 9} r={1.8} />
            </g>
          ))}
        </g>
      ))}
    </svg>
  );
}

const FLAKES = Array.from({ length: 14 }, (_, i) => ({
  '--x': `${(i * 37) % 100}%`,
  '--dl': `${((i * 0.13) % 0.9).toFixed(2)}s`,
  '--du': `${1.5 + ((i * 7) % 5) / 10}s`,
  '--dx': `${((i % 5) - 2) * 6}px`,
  '--sz': `${2 + (i % 3)}px`,
})) as V[];

/** Fica `true` por ~2,6 s quando `on` passa de desligado para ligado (toque, voz ou Home Assistant). */
export function useJustOn(on: boolean, ms = 2600) {
  const prev = useRef(on);
  const [just, setJust] = useState(false);
  useEffect(() => {
    const was = prev.current;
    prev.current = on;
    if (!on) { setJust(false); return; }
    if (was) return;
    setJust(true);
    const t = setTimeout(() => setJust(false), ms);
    return () => clearTimeout(t);
  }, [on, ms]);
  return just;
}

export function XmasArt({ kind, on }: { kind: XmasKind; on: boolean }) {
  const just = useJustOn(on);
  return (
    <>
      <span className={`xm-art xm-${kind}${just ? ' just-on' : ''}`} aria-hidden="true">
        {kind === 'tree' ? <Tree /> : <Curtain />}
      </span>
      {just && (
        <span className="xm-snow" aria-hidden="true">
          {FLAKES.map((st, i) => <em key={i} style={st} />)}
        </span>
      )}
    </>
  );
}
