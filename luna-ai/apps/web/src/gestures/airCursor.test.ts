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

  it('pinça simples = toque onde começou; tremida de um quadro não conta', () => {
    const c = new AirCursor();
    let t = 0;
    c.push(hand(camX(0.3), 0.4, false), t);
    c.push(hand(camX(0.3), 0.4, true), (t += 40));
    expect(c.push(hand(camX(0.3), 0.4, false), (t += 40)).event).toBeNull(); // 40 ms: tremida
    c.push(hand(camX(0.3), 0.4, true), (t += 60));
    expect(c.push(hand(camX(0.3), 0.4, true), (t += 60)).event).toBeNull();
    const up = c.push(hand(camX(0.3), 0.4, false), (t += 60)).event;
    expect(up).toMatchObject({ type: 'tap' });
    expect(up && Math.abs(up.x - 0.3)).toBeLessThan(0.01);
  });

  it('pinça demorada e solta no lugar também é toque', () => {
    const c = new AirCursor();
    let t = 0;
    for (let i = 0; i < 15; i++) c.push(hand(camX(0.5), 0.4, true), (t += 60));
    expect(c.push(hand(camX(0.5), 0.4, false), (t += 60)).event?.type).toBe('tap');
  });

  it('pinça arrastada para a direita = ligar, uma vez só', () => {
    const c = new AirCursor();
    let t = 0;
    c.push(hand(camX(0.3), 0.4, false), t);
    for (let i = 0; i < 10; i++) c.push(hand(camX(0.3), 0.4, true), (t += 60));
    const evs = [];
    for (let s = 0.3; s <= 0.55; s += 0.03) {
      const r = c.push(hand(camX(s), 0.4, true), (t += 50));
      if (r.event) evs.push(r.event);
    }
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({ type: 'swipe', dir: 'right' });
    expect(c.push(hand(camX(0.55), 0.4, false), (t += 60)).event).toBeNull(); // soltar depois não vira toque
  });

  it('arrastar para a esquerda = desligar', () => {
    const c = new AirCursor();
    let t = 0;
    for (let i = 0; i < 10; i++) c.push(hand(camX(0.6), 0.4, true), (t += 60));
    let ev = null;
    for (let s = 0.6; s >= 0.3; s -= 0.03) ev = ev ?? c.push(hand(camX(s), 0.4, true), (t += 50)).event;
    expect(ev).toMatchObject({ type: 'swipe', dir: 'left' });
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
      [0.6, palm(0.5, 0.5)],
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
