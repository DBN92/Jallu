import { describe, expect, it } from 'vitest';
import { AIR, AirCursor, pinchRatio, toScreen, type Pt } from './airCursor';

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

  it('pinça curta não vale; pinça segurada e solta = toque onde começou', () => {
    const c = new AirCursor();
    let t = 0;
    c.push(hand(camX(0.3), 0.4, false), t);
    c.push(hand(camX(0.3), 0.4, true), (t += 60));
    expect(c.push(hand(camX(0.3), 0.4, false), (t += 200)).event).toBeNull();
    c.push(hand(camX(0.3), 0.4, true), (t += 60));
    let ev = null;
    for (let i = 0; i < 10; i++) {
      const r = c.push(hand(camX(0.3), 0.4, true), (t += 60));
      ev = ev ?? r.event;
      if (i === 9) expect(r.frame.progress).toBe(1);
    }
    expect(ev).toBeNull();
    const up = c.push(hand(camX(0.3), 0.4, false), (t += 60)).event;
    expect(up?.type).toBe('tap');
  });

  it('pinça segurada e arrastada para a direita = ligar, uma vez só', () => {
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
