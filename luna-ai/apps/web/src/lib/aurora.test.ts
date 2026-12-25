import { describe, expect, it } from 'vitest';
import { auroraLayers, auroraLevel, smoothLevel, syntheticLevel } from './aurora';

const spread = (pts: [number, number][], c: number) => Math.max(...pts.map(([x, y]) => Math.hypot(x - c, y - c)));

describe('Aurora (bolha da voz)', () => {
  it('três camadas fechadas, dentro do quadro', () => {
    const layers = auroraLayers(400, 1, 1, 'speaking');
    expect(layers).toHaveLength(3);
    for (const l of layers) {
      expect(l.points).toHaveLength(65);
      for (const [x, y] of l.points) {
        expect(x).toBeGreaterThan(0);
        expect(y).toBeGreaterThan(0);
        expect(x).toBeLessThan(400);
        expect(y).toBeLessThan(400);
      }
    }
  });

  it('cresce com a voz', () => {
    const calada = spread(auroraLayers(400, 1, 0, 'speaking')[0]!.points, 200);
    const alta = spread(auroraLayers(400, 1, 1, 'speaking')[0]!.points, 200);
    expect(alta).toBeGreaterThan(calada * 1.2);
  });

  it('pensando gira mais rápido que falando', () => {
    const passo = (s: 'processing' | 'speaking') => {
      const a = auroraLayers(400, 1, 0, s)[0]!.points[10]!;
      const b = auroraLayers(400, 1.1, 0, s)[0]!.points[10]!;
      return Math.hypot(a[0] - b[0], a[1] - b[1]);
    };
    expect(passo('processing')).toBeGreaterThan(passo('speaking'));
  });

  it('usa o volume real quando existe; sem ele, finge sílabas ao falar', () => {
    expect(auroraLevel(0.8, 'speaking', 0.14, true)).toBe(0.8);
    expect(auroraLevel(0, 'speaking', 0.14, false)).toBeGreaterThan(0.3);
    expect(auroraLevel(0, 'speaking', 3.5, false)).toBe(0); // pausa entre frases
    expect(auroraLevel(0.9, 'processing', 0.14, true)).toBeLessThan(0.3);
  });

  it('sílabas de mentira ficam entre 0 e 1', () => {
    for (let t = 0; t < 10; t += 0.07) {
      const v = syntheticLevel(t);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });

  it('suaviza: sobe rápido, desce devagar', () => {
    expect(smoothLevel(0, 1)).toBe(0.5);
    expect(smoothLevel(1, 0)).toBeCloseTo(0.88);
  });
});
