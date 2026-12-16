import { describe, expect, it } from 'vitest';
import { AIR, AirCursor, PalmWake, pinchRatio, toScreen, type Pt } from './airCursor';

/** Mão de mentira: pulso embaixo, base do dedo médio acima; polegar e indicador perto ou longe */
function hand(cx: number, cy: number, pinch: boolean): Pt[] {
  const pts: Pt[] = Array.from({ length: 21 }, () => ({ x: cx, y: cy }));
  pts[0] = { x: cx, y: cy + 0.2 };
  pts[9] = { x: cx, y: cy };
  const gap = pinch ? 0.02 : 0.15;
  pts[4] = { x: cx - gap / 2, y: cy - 0.05 };
  pts[8] = { x: cx + gap / 2, y: cy - 0.05 };
  return pts;
}
/** Câmera x para que o cursor (espelhado) fique em sx na tela */
const camX = (sx: number) => 1 - (AIR.box.x0 + sx * (AIR.box.x1 - AIR.box.x0));

describe('cursor no ar', () => {
  it('pinça medida pelo tamanho da mão', () => {
    expect(pinchRatio(hand(0.5, 0.5, true))).toBeLessThan(AIR.pinchOn);
    expect(pinchRatio(hand(0.5, 0.5, false))).toBeGreaterThan(AIR.pinchOff);
  });

  it('espelha a câmera da frente', () => {
    expect(toScreen({ x: 0.75, y: 0.4 }).x).toBeLessThan(0.5);
    expect(toScreen({ x: 0.05, y: 2 })).toEqual({ x: 1, y: 1 });
  });

  it('pinça simples toca na hora em que os dedos fecham, no lugar onde começou', () => {
    const c = new AirCursor();
    let t = 0;
    c.push(hand(camX(0.3), 0.4, false), t);
    expect(c.push(hand(camX(0.3), 0.4, true), (t += 60)).event).toBeNull(); // 1º quadro: ainda confere
    const ev = c.push(hand(camX(0.32), 0.43, true), (t += 60)).event; // 2º quadro: toca (mão mexeu um pouco)
    expect(ev).toMatchObject({ type: 'tap' });
    expect(ev && Math.abs(ev.x - 0.3)).toBeLessThan(0.01);
  });

  it('um toque por pinça: segurar ou arrastar não toca de novo', () => {
    const c = new AirCursor();
    let t = 0;
    const evs = [];
    for (let i = 0; i < 15; i++) {
      const r = c.push(hand(camX(0.3 + i * 0.02), 0.4, true), (t += 60));
      if (r.event) evs.push(r.event);
    }
    expect(c.push(hand(camX(0.6), 0.4, false), (t += 60)).event).toBeNull();
    expect(evs).toHaveLength(1);
    // abriu e fechou de novo: outro toque
    c.push(hand(camX(0.6), 0.4, true), (t += 60));
    expect(c.push(hand(camX(0.6), 0.4, true), (t += 60)).event?.type).toBe('tap');
  });

  it('tremida de um quadro (pinça que some logo) não toca', () => {
    const c = new AirCursor();
    let t = 0;
    c.push(hand(camX(0.5), 0.4, false), t);
    expect(c.push(hand(camX(0.5), 0.4, true), (t += 40)).event).toBeNull();
    expect(c.push(hand(camX(0.5), 0.4, false), (t += 40)).event).toBeNull();
    expect(c.push(hand(camX(0.5), 0.4, false), (t += 60)).event).toBeNull();
  });

  it('perdeu a mão no meio da pinça: cancela', () => {
    const c = new AirCursor();
    let t = 0;
    for (let i = 0; i < 10; i++) c.push(hand(camX(0.5), 0.4, true), (t += 60));
    c.push(null, (t += 500));
    const r = c.push(hand(camX(0.5), 0.4, false), (t += 60));
    expect(r.event).toBeNull();
    expect(r.frame.hand).toBe(true);
  });
});

describe('ligar o cursor com a mão aberta', () => {
  const palm = (cx: number, cy: number, size = 0.25): Pt[] => {
    const pts: Pt[] = Array.from({ length: 21 }, () => ({ x: cx, y: cy }));
    pts[0] = { x: cx, y: cy + size / 2 };
    for (const i of [8, 12, 16, 20]) pts[i] = { x: cx + (i - 14) * 0.005, y: cy - size / 2 };
    pts[9] = { x: cx, y: cy };
    return pts;
  };
  it('mão aberta parada por 1,5 s liga', () => {
    const w = new PalmWake();
    let t = 0;
    let on = false;
    for (let i = 0; i < 6; i++) on = w.push('open_palm', 0.9, palm(0.5, 0.5), (t += 300)) || on;
    expect(on).toBe(true);
  });
  it('1 s não basta', () => {
    const w = new PalmWake();
    let t = 0;
    let on = false;
    for (let i = 0; i < 3; i++) on = w.push('open_palm', 0.9, palm(0.5, 0.5), (t += 300)) || on;
    expect(on).toBe(false);
  });
  it('um quadro perdido no meio não zera a contagem', () => {
    const w = new PalmWake();
    let t = 0;
    let on = false;
    for (let i = 0; i < 7; i++) on = w.push(i === 2 ? null : 'open_palm', 0.9, palm(0.5, 0.5), (t += 200)) || on;
    expect(on).toBe(true);
  });
  it('acenando (mão andando) não liga', () => {
    const w = new PalmWake();
    let t = 0;
    let on = false;
    for (let i = 0; i < 12; i++) on = w.push('open_palm', 0.9, palm(0.3 + (i % 2) * 0.15, 0.5), (t += 300)) || on;
    expect(on).toBe(false);
  });
  it('mão pequena (longe), incerta ou de cabeça para baixo não liga', () => {
    for (const [score, pts] of [
      [0.9, palm(0.5, 0.5, 0.06)],
      [0.5, palm(0.5, 0.5)],
      [0.9, palm(0.5, 0.5).map((p) => ({ x: p.x, y: 1 - p.y }))],
    ] as [number, Pt[]][]) {
      const w = new PalmWake();
      let t = 0;
      let on = false;
      for (let i = 0; i < 10; i++) on = w.push('open_palm', score, pts, (t += 300)) || on;
      expect(on).toBe(false);
    }
  });
});
