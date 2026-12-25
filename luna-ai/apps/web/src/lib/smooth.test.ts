import { describe, expect, it } from 'vitest';
import { FxGovernor } from './smooth';

const good = { fps: 60, slowPct: 0 };
const bad = { fps: 38, slowPct: 12 };

describe('FxGovernor', () => {
  it('ignora um engasgo isolado', () => {
    const g = new FxGovernor(0);
    expect([bad, good, bad, good].map((m) => g.push(m))).toEqual([false, false, false, false]);
    expect(g.level).toBe(0);
  });
  it('desce um degrau por vez e para no último', () => {
    const g = new FxGovernor(0);
    expect([bad, bad, bad, bad, bad, bad].map((m) => g.push(m))).toEqual([false, true, false, true, false, false]);
    expect(g.level).toBe(2);
  });
  it('conta também quadros lentos com média boa', () => {
    const g = new FxGovernor(0);
    g.push({ fps: 57, slowPct: 9 });
    expect(g.push({ fps: 57, slowPct: 9 })).toBe(true);
  });
});
