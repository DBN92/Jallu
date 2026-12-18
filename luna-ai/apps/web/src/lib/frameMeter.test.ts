import { describe, expect, it, vi } from 'vitest';
import { AdaptiveScale, FrameMeter } from './frameMeter';
import { onVoiceScreen, setVoiceOpen, voiceOpen } from './voiceScreen';
import { smoothLevel } from './aurora';

describe('fluidez da tela de voz', () => {
  it('mede quadros por segundo, o pior e os lentos', () => {
    const m = new FrameMeter();
    let t = 1000;
    m.push(t);
    for (let i = 0; i < 99; i++) m.push((t += 20));
    m.push((t += 120));
    expect(m.summary()).toEqual({ fps: 48, worst: 120, slowPct: 1 });
  });
  it('não conta a tela oculta nem conversa curta', () => {
    const m = new FrameMeter();
    [10, 26, 42, 60_000, 60_016].forEach((t) => m.push(t));
    expect(m.summary()).toBeNull();
  });
  it('baixa a resolução só se ficar lento de forma contínua', () => {
    const ok = new AdaptiveScale(1.5);
    for (let i = 0; i < 300; i++) expect(ok.push(i % 40 === 0 ? 300 : 17)).toBe(false);
    const lento = new AdaptiveScale(1.5);
    let mudou = 0;
    for (let i = 0; i < 500; i++) if (lento.push(40)) mudou++;
    expect(lento.scale).toBe(0.75);
    expect(mudou).toBe(3);
  });
  it('avisa só quando a tela de voz abre ou fecha', () => {
    const f = vi.fn();
    const off = onVoiceScreen(f);
    setVoiceOpen(true);
    setVoiceOpen(true);
    expect(voiceOpen()).toBe(true);
    setVoiceOpen(false);
    off();
    setVoiceOpen(true);
    setVoiceOpen(false);
    expect(f).toHaveBeenCalledTimes(2);
  });
  it('a suavização anda o mesmo tanto a 60 ou a 20 quadros por segundo', () => {
    let a = 1;
    for (let i = 0; i < 3; i++) a = smoothLevel(a, 0);
    expect(smoothLevel(1, 0, 3)).toBeCloseTo(a);
  });
});
