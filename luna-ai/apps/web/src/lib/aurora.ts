/**
 * Aurora: bolha de luz da conversa por voz (tema Painel e Céu). Cálculos puros, sem canvas, para testar.
 */
export type AuroraState = 'idle' | 'listening' | 'processing' | 'acting' | 'speaking' | 'error';

/** Volume de mentira (sílabas com pausas) quando a voz não informa o volume real (voz básica, Piper). */
export function syntheticLevel(t: number): number {
  if (t % 4.2 >= 3.1) return 0;
  return Math.max(0, Math.sin(t * 11.3) * 0.6 + Math.sin(t * 5.1) * 0.4) * 0.6;
}

/**
 * Volume usado no desenho: o real quando existe; sem volume real, ao falar ou ouvir, o de mentira
 * (assim a bolha não fica parada na voz básica). Pensando, a bolha só gira.
 */
export function auroraLevel(real: number, state: AuroraState, t: number, sawRealRecently: boolean): number {
  if (state === 'processing' || state === 'acting' || state === 'idle' || state === 'error') return Math.min(1, real * 0.3);
  if (sawRealRecently) return Math.min(1, Math.max(0, real));
  return syntheticLevel(t) * (state === 'speaking' ? 1 : 0.6);
}

/** Suaviza: sobe rápido, desce devagar (a bolha não treme). `frames`: quadros de 1/60 s que se passaram. */
export function smoothLevel(prev: number, target: number, frames = 1): number {
  return prev + (target - prev) * (1 - Math.pow(target > prev ? 0.5 : 0.88, frames));
}

export interface AuroraLayer {
  /** pontos do contorno [x, y] em pixels */
  points: [number, number][];
  /** raio base da camada (para o degradê) */
  radius: number;
  color: [number, number, number];
  alpha: number;
}

const LAYERS: { color: [number, number, number]; phase: number; alpha: number }[] = [
  { color: [56, 189, 248], phase: 0, alpha: 0.55 },
  { color: [165, 243, 252], phase: 2.1, alpha: 0.5 },
  { color: [240, 249, 255], phase: 4.2, alpha: 0.28 },
];

/** Contorno das três camadas da bolha para um tamanho S, tempo t (s) e volume L (0..1). */
export function auroraLayers(S: number, t: number, L: number, state: AuroraState, steps = 64): AuroraLayer[] {
  const R = S * 0.27 * (1 + L * 0.22);
  const c = S / 2;
  const spin = state === 'processing' || state === 'acting' ? 1.6 : 0.5;
  return LAYERS.map(({ color, phase, alpha }) => {
    const points: [number, number][] = [];
    for (let i = 0; i <= steps; i++) {
      const th = (i / steps) * Math.PI * 2;
      const w = Math.sin(th * 2 + t * spin + phase) * (0.07 + L * 0.12) + Math.sin(th * 3 - t * 1.3 + phase) * (0.05 + L * 0.1) + Math.sin(th * 5 + t * 2.2) * L * 0.05;
      const r = R * (1 + w);
      points.push([c + Math.cos(th) * r + Math.cos(t * 0.7 + phase) * S * 0.03, c + Math.sin(th) * r + Math.sin(t * 0.9 + phase) * S * 0.03]);
    }
    return { points, radius: R, color, alpha };
  });
}
