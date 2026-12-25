import type { LiveBgId } from './catalog';
import { covered, dragging } from '../lib/smooth';

/**
 * Desenhos dos fundos (canvas). Para o tablet A9+ e a Fire TV:
 * - os suaves são desenhados pequenos (1/3 a 1/6 da tela) e esticados, o que já desfoca de graça;
 * - no máximo 30 quadros por segundo, e param quando a tela some (aba escondida);
 * - `still`: desenha um quadro só e não anima (Reduzir animações / movimento reduzido do aparelho).
 */
type Ctx = {
  box: HTMLElement;
  host: HTMLElement;
  still: boolean;
  /** Tempo mínimo entre desenhos (ms); padrão 33 = 30 por segundo */
  gap?: () => number;
  /** A cada quadro da tela, para medir a fluidez */
  onFrame?: (now: number) => void;
};
type Frame = () => void;

export function startLiveBg(id: LiveBgId, o: Ctx): () => void {
  const { box } = o;
  const cleanups: (() => void)[] = [];
  let mx = 0.5;
  let my = 0.5;
  const onMove = (e: PointerEvent) => {
    const r = box.getBoundingClientRect();
    mx = (e.clientX - r.left) / Math.max(1, r.width);
    my = (e.clientY - r.top) / Math.max(1, r.height);
  };
  o.host.addEventListener('pointermove', onMove, { passive: true });
  cleanups.push(() => o.host.removeEventListener('pointermove', onMove));

  const canvas = (scale: number) => {
    const c = document.createElement('canvas');
    c.width = Math.max(2, Math.ceil(box.clientWidth / scale));
    c.height = Math.max(2, Math.ceil(box.clientHeight / scale));
    c.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
    box.appendChild(c);
    return [c, c.getContext('2d')!] as const;
  };
  // camada por cima dos cartões (sem pegar toques), para o que precisa aparecer na frente
  const overlay = () => {
    const c = document.createElement('canvas');
    c.width = Math.max(2, Math.ceil(box.clientWidth));
    c.height = Math.max(2, Math.ceil(box.clientHeight));
    c.setAttribute('aria-hidden', 'true');
    // Só na tela inicial fica na frente dos cartões (abaixo de qualquer janela, z 2). Na miniatura de
    // Ajustes e nas outras páginas (Carro, Luiza) fica dentro da própria camada do fundo.
    const front = o.host !== box && o.host.classList.contains('pn-home');
    c.style.cssText = `position:${front ? 'fixed' : 'absolute'};inset:0;width:100%;height:100%;pointer-events:none;z-index:2`;
    (front ? o.host : box).appendChild(c);
    cleanups.push(() => c.remove());
    return [c, c.getContext('2d')!] as const;
  };
  const blob = (g: CanvasRenderingContext2D, x: number, y: number, r: number, col: string) => {
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, col);
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  };

  let t = o.still ? 240 : 0;
  const frame: Frame = BUILDERS[id]({ canvas, overlay, blob, box, get t() { return t; }, get mx() { return mx; }, get my() { return my; } });

  if (o.still) frame();
  else {
    let raf = 0;
    let last = 0;
    let wait = 0;
    const tick = (now: number) => {
      // Tapado pelo descanso de tela ou pela voz: não desenha nada, só confere de vez em quando
      if (covered()) {
        wait = window.setTimeout(() => (raf = requestAnimationFrame(tick)), 400);
        return;
      }
      raf = requestAnimationFrame(tick);
      o.onFrame?.(now);
      // Com o dedo arrastando, o fundo espera: a tela inteira fica para o que está sob o dedo
      if (dragging(now) || now - last < (o.gap?.() ?? 33)) return;
      last = now;
      t++;
      frame();
    };
    const vis = () => {
      cancelAnimationFrame(raf);
      clearTimeout(wait);
      if (document.visibilityState === 'visible') raf = requestAnimationFrame(tick);
    };
    vis();
    document.addEventListener('visibilitychange', vis);
    cleanups.push(() => {
      cancelAnimationFrame(raf);
      clearTimeout(wait);
      document.removeEventListener('visibilitychange', vis);
    });
  }
  return () => {
    cleanups.forEach((f) => f());
    box.replaceChildren();
  };
}

interface Kit {
  canvas: (scale: number) => readonly [HTMLCanvasElement, CanvasRenderingContext2D];
  overlay: () => readonly [HTMLCanvasElement, CanvasRenderingContext2D];
  blob: (g: CanvasRenderingContext2D, x: number, y: number, r: number, col: string) => void;
  box: HTMLElement;
  readonly t: number;
  readonly mx: number;
  readonly my: number;
}

const BUILDERS: Record<LiveBgId, (k: Kit) => Frame> = {
  /** Cortinas de aurora boreal no alto da tela */
  aurora: (k) => {
    const [c, g] = k.canvas(6);
    const bands: [string, number, number][] = [
      ['56,189,248', 0, 0.55],
      ['94,234,212', 1.7, 0.45],
      ['14,165,233', 3.1, 0.5],
      ['45,212,191', 4.4, 0.35],
    ];
    return () => {
      const { t } = k;
      g.clearRect(0, 0, c.width, c.height);
      g.globalCompositeOperation = 'lighter';
      for (const [col, ph, a] of bands)
        for (let x = 0; x < c.width; x += 2) {
          const y = c.height * (0.28 + 0.1 * Math.sin(x * 0.03 + t * 0.012 + ph) + 0.06 * Math.sin(x * 0.011 - t * 0.007 + ph * 2));
          const h = c.height * (0.25 + 0.12 * Math.sin(x * 0.05 + t * 0.02 + ph));
          const gr = g.createLinearGradient(0, y - h, 0, y + h * 0.3);
          gr.addColorStop(0, `rgba(${col},0)`);
          gr.addColorStop(0.75, `rgba(${col},${a * (0.6 + 0.4 * Math.sin(x * 0.07 + t * 0.03 + ph))})`);
          gr.addColorStop(1, `rgba(${col},0)`);
          g.fillStyle = gr;
          g.fillRect(x, y - h, 2, h * 1.3);
        }
      g.globalCompositeOperation = 'source-over';
    };
  },

  /** Nuvens de cor girando, estrelas piscando e uma estrela cadente de vez em quando */
  nebulosa: (k) => {
    const [c, g] = k.canvas(5);
    const [s, sg] = k.canvas(1);
    const stars = Array.from({ length: Math.round((s.width * s.height) / 4000) }, () => ({ x: Math.random() * s.width, y: Math.random() * s.height, r: Math.random() * 1.6 + 0.3, p: Math.random() * 6 }));
    const clouds: [string, number, number][] = [
      ['56,189,248', 0.55, 0],
      ['94,234,212', 0.4, 2.1],
      ['59,130,246', 0.45, 4.2],
      ['165,243,252', 0.25, 1],
    ];
    return () => {
      const { t } = k;
      g.clearRect(0, 0, c.width, c.height);
      g.globalCompositeOperation = 'lighter';
      clouds.forEach(([col, a, ph], i) => {
        const ang = t * 0.004 + ph;
        const rr = c.width * (0.22 + i * 0.04);
        k.blob(g, c.width * 0.5 + Math.cos(ang) * rr, c.height * 0.45 + Math.sin(ang * 1.3) * rr * 0.5, c.width * (0.32 - i * 0.03), `rgba(${col},${a})`);
      });
      g.globalCompositeOperation = 'source-over';
      sg.clearRect(0, 0, s.width, s.height);
      for (const p of stars) {
        sg.fillStyle = `rgba(230,248,255,${0.3 + 0.7 * Math.abs(Math.sin(t * 0.04 + p.p))})`;
        sg.beginPath();
        sg.arc(p.x, p.y, p.r, 0, 7);
        sg.fill();
      }
      const q = (t % 90) / 18;
      if (q < 1) {
        const x = s.width * 0.85 - q * 500;
        const y = 40 + q * 230;
        const gr = sg.createLinearGradient(x, y, x + 160, y - 74);
        gr.addColorStop(0, `rgba(255,255,255,${1 - q})`);
        gr.addColorStop(1, 'rgba(255,255,255,0)');
        sg.strokeStyle = gr;
        sg.lineWidth = 2.2;
        sg.beginPath();
        sg.moveTo(x, y);
        sg.lineTo(x + 160, y - 74);
        sg.stroke();
      }
    };
  },

  /** Natal: pisca-pisca no alto, luzes coloridas desfocadas e neve caindo (segue o dedo de leve) */
  natal: (k) => {
    const [b, bg] = k.canvas(5);
    const [c, g] = k.canvas(1);
    const W = c.width;
    const H = c.height;
    const COLS = ['248,113,113', '74,222,128', '252,211,77', '96,165,250'];
    // brilho pronto de cada cor (desenhar gradiente a cada quadro pesa no tablet)
    const sprite = (col: string) => {
      const s = document.createElement('canvas');
      s.width = s.height = 32;
      const sg = s.getContext('2d')!;
      const gr = sg.createRadialGradient(16, 16, 0, 16, 16, 16);
      gr.addColorStop(0, `rgba(${col},1)`);
      gr.addColorStop(0.25, `rgba(${col},0.55)`);
      gr.addColorStop(1, `rgba(${col},0)`);
      sg.fillStyle = gr;
      sg.fillRect(0, 0, 32, 32);
      return s;
    };
    const glows = COLS.map(sprite);
    const flakeImg = sprite('255,255,255');
    const bokeh = Array.from({ length: 9 }, (_, i) => ({ x: Math.random(), y: 0.15 + Math.random() * 0.75, r: 0.08 + Math.random() * 0.1, c: i % 4, p: Math.random() * 6, v: (Math.random() - 0.5) * 0.0004 }));
    // dois fios de pisca-pisca caídos no alto da tela
    const strands = [0, 1].map((j) => {
      const y0 = H * (0.02 + j * 0.05);
      const sag = H * (0.06 + j * 0.03);
      const n = Math.max(10, Math.round(W / (70 + j * 20)));
      const pts = Array.from({ length: n }, (_, i) => {
        const u = (i + 0.5) / n;
        return { x: u * W, y: y0 + sag * 4 * u * (1 - u) + Math.sin(u * 18 + j) * 3, c: (i + j * 2) % 4, p: Math.random() * 6 };
      });
      return { y0, sag, pts };
    });
    const area = (W * H) / 9000;
    const flakes = Array.from({ length: Math.round(Math.min(220, area)) }, () => ({ x: Math.random() * W, y: Math.random() * H, z: Math.random(), p: Math.random() * 6 }));
    // trenó: cruza o céu a cada ~20 s (o primeiro logo no começo), deixando brilho dourado que cai
    const [ov, og] = k.overlay();
    const SLED = 300; // quadros da travessia (~10 s)
    const EVERY = 620;
    const sc = W < 320 ? W / 520 : Math.min(1.7, Math.max(0.9, W / 760)); // miniatura de Ajustes: pequeno
    const span = 175 * sc;
    const gold = sprite('253,230,138');
    const trail: { x: number; y: number; vx: number; vy: number; life: number }[] = [];
    const ink = 'rgba(254,243,199,0.92)';
    const reindeer = (x: number, y: number, ph: number, t: number) => {
      const lf = Math.sin(t * 0.32 + ph);
      og.save();
      og.translate(x, y);
      og.fillStyle = ink;
      og.strokeStyle = ink;
      og.lineCap = 'round';
      og.beginPath();
      og.ellipse(0, 0, 13, 5.5, 0, 0, 7);
      og.fill();
      og.lineWidth = 4;
      og.beginPath();
      og.moveTo(9, -2);
      og.lineTo(15, -9);
      og.stroke();
      og.beginPath();
      og.ellipse(18.5, -11, 4.2, 2.6, -0.3, 0, 7);
      og.fill();
      og.lineWidth = 1.4;
      og.beginPath();
      og.moveTo(16.5, -13); og.lineTo(13.5, -21); og.moveTo(14.8, -17.5); og.lineTo(11, -19.5);
      og.moveTo(18.5, -13.5); og.lineTo(20.5, -22); og.moveTo(19.6, -18.5); og.lineTo(23.5, -20);
      og.stroke();
      og.lineWidth = 2;
      og.beginPath();
      og.moveTo(8, 3); og.lineTo(13 + 3 * lf, 8 - lf); og.lineTo(16 + 3 * lf, 6 - lf);
      og.moveTo(5, 4); og.lineTo(9 + 3 * lf, 10);
      og.moveTo(-9, 3); og.lineTo(-16 - 3 * lf, 8 + lf);
      og.moveTo(-6, 4); og.lineTo(-13 - 3 * lf, 10 + lf);
      og.moveTo(-12, -2); og.lineTo(-16, -5);
      og.stroke();
      og.restore();
    };
    const sleigh = (x: number, y: number) => {
      og.save();
      og.translate(x, y);
      og.fillStyle = ink;
      og.strokeStyle = ink;
      og.lineCap = 'round';
      og.lineWidth = 1.8;
      og.beginPath();
      og.moveTo(-24, 11); og.lineTo(16, 11); og.quadraticCurveTo(24, 11, 22, 3);
      og.moveTo(-14, 7); og.lineTo(-14, 11); og.moveTo(8, 7); og.lineTo(8, 11);
      og.stroke();
      og.beginPath();
      og.moveTo(-22, 7); og.lineTo(12, 7); og.quadraticCurveTo(18, 4, 17, -3); og.lineTo(6, -3); og.lineTo(-14, -3);
      og.quadraticCurveTo(-20, -10, -25, -12); og.quadraticCurveTo(-24, -2, -22, 7);
      og.fill();
      og.beginPath();
      og.arc(-15, -9, 6.5, 0, 7);
      og.fill();
      og.beginPath();
      og.ellipse(-3, -8, 6, 5.5, 0, 0, 7);
      og.fill();
      og.beginPath();
      og.arc(-2, -16, 3.6, 0, 7);
      og.fill();
      og.fillStyle = 'rgba(248,113,113,0.95)';
      og.beginPath();
      og.moveTo(-5.5, -17.5); og.lineTo(1.5, -17.5); og.lineTo(5, -24); og.closePath();
      og.fill();
      og.fillStyle = ink;
      og.beginPath();
      og.arc(5.3, -24.2, 1.6, 0, 7);
      og.fill();
      og.restore();
    };
    const drawSled = (t: number) => {
      const f = t % EVERY - 60;
      if (f < 0 || f > SLED) return;
      const u = f / SLED;
      const x = -span + u * (W + span * 2);
      const y = H * (0.42 - 0.22 * Math.sin(u * Math.PI)) + Math.sin(t * 0.08) * 4;
      const ang = -Math.atan(((H * 0.22 * Math.PI) / (W + span * 2)) * Math.cos(u * Math.PI)) * 0.9;
      // brilho que sai do trenó
      for (let i = 0; i < 2; i++)
        trail.push({ x: x - Math.cos(ang) * 22 * sc, y: y + 8 * sc, vx: -0.6 - Math.random() * 0.8, vy: 0.2 + Math.random() * 0.5, life: 70 + Math.random() * 40 });
      og.save();
      og.translate(x, y);
      og.rotate(ang);
      og.scale(sc, sc);
      og.globalAlpha = 0.25;
      og.drawImage(gold, -60, -50, 240, 100);
      og.globalAlpha = 1;
      og.strokeStyle = 'rgba(254,243,199,0.55)';
      og.lineWidth = 0.8;
      og.beginPath();
      og.moveTo(16, -2); og.lineTo(150, -10);
      og.moveTo(16, 0); og.lineTo(150, -6);
      og.stroke();
      sleigh(0, 0);
      reindeer(56, -4, 0, t);
      reindeer(94, -7, 1.2, t);
      reindeer(132, -10, 2.4, t);
      og.restore();
    };
    return () => {
      const { t } = k;
      // luzes desfocadas
      bg.clearRect(0, 0, b.width, b.height);
      bg.globalCompositeOperation = 'lighter';
      for (const o of bokeh) {
        o.x = (o.x + o.v + 1) % 1;
        const a = 0.18 + 0.12 * Math.sin(t * 0.02 + o.p);
        k.blob(bg, o.x * b.width, o.y * b.height, o.r * b.width, `rgba(${COLS[o.c]},${a.toFixed(3)})`);
      }
      bg.globalCompositeOperation = 'source-over';
      g.clearRect(0, 0, W, H);
      // fio e lâmpadas
      g.strokeStyle = 'rgba(148,163,184,0.35)';
      g.lineWidth = 1;
      for (const s of strands) {
        g.beginPath();
        s.pts.forEach((q, i) => (i ? g.lineTo(q.x, q.y) : g.moveTo(q.x, q.y)));
        g.stroke();
      }
      g.globalCompositeOperation = 'lighter';
      for (const s of strands)
        for (const q of s.pts) {
          const on = 0.55 + 0.45 * Math.sin(t * 0.05 + q.p);
          g.globalAlpha = on;
          const r = 9 + on * 5;
          g.drawImage(glows[q.c], q.x - r, q.y + 4 - r, r * 2, r * 2);
        }
      g.globalAlpha = 1;
      // neve: perto = maior e mais rápida
      const wind = (k.mx - 0.5) * 1.2;
      for (const f of flakes) {
        const sp = 0.35 + f.z * 1.1;
        f.y += sp;
        f.x += Math.sin(t * 0.02 + f.p) * 0.3 + wind * sp;
        if (f.y > H + 6) { f.y = -6; f.x = Math.random() * W; }
        if (f.x < -6) f.x = W + 6;
        else if (f.x > W + 6) f.x = -6;
        const r = 1.4 + f.z * 3.2;
        g.globalAlpha = 0.35 + f.z * 0.55;
        g.drawImage(flakeImg, f.x - r * 2, f.y - r * 2, r * 4, r * 4);
      }
      g.globalAlpha = 1;
      g.globalCompositeOperation = 'source-over';
      // Entre uma passagem e outra do trenó, a camada da frente (tela inteira) sai da composição
      const f = (t % EVERY) - 60;
      const busy = trail.length > 0 || (f >= 0 && f <= SLED);
      ov.style.display = busy ? '' : 'none';
      if (!busy) return;
      og.clearRect(0, 0, ov.width, ov.height);
      drawSled(t);
      og.globalCompositeOperation = 'lighter';
      for (let i = trail.length - 1; i >= 0; i--) {
        const p = trail[i];
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.01;
        if (--p.life <= 0) { trail.splice(i, 1); continue; }
        const a = Math.min(1, p.life / 60);
        og.globalAlpha = a * (0.6 + 0.4 * Math.sin(p.life * 0.5));
        const r = 3 + a * 4;
        og.drawImage(gold, p.x - r, p.y - r, r * 2, r * 2);
      }
      og.globalAlpha = 1;
      og.globalCompositeOperation = 'source-over';
    };
  },

  /** Chuva forte inclinada, névoa embaixo e relâmpago que ilumina a tela */
  tempestade: (k) => {
    const [m, mg] = k.canvas(6);
    const [c, g] = k.canvas(1);
    const flash = document.createElement('div');
    flash.style.cssText = 'position:absolute;inset:0;background:radial-gradient(ellipse at 70% 0%,rgba(200,235,255,.55),rgba(120,180,230,.12) 60%,transparent);opacity:0;transition:opacity .08s';
    k.box.appendChild(flash);
    const drops = Array.from({ length: Math.round((c.width * c.height) / 3900) }, () => ({ x: Math.random() * c.width, y: Math.random() * c.height, l: Math.random() * 22 + 12, v: Math.random() * 8 + 14, a: Math.random() * 0.35 + 0.15 }));
    return () => {
      const { t } = k;
      mg.clearRect(0, 0, m.width, m.height);
      k.blob(mg, m.width * (0.3 + 0.2 * Math.sin(t * 0.01)), m.height * 0.9, m.width * 0.5, 'rgba(100,150,190,.25)');
      k.blob(mg, m.width * (0.75 + 0.1 * Math.cos(t * 0.013)), m.height * 0.8, m.width * 0.4, 'rgba(56,120,170,.22)');
      g.clearRect(0, 0, c.width, c.height);
      g.lineWidth = 1.2;
      for (const p of drops) {
        p.y += p.v;
        p.x -= p.v * 0.22;
        if (p.y > c.height) {
          p.y = -30;
          p.x = Math.random() * c.width * 1.3;
        }
        g.strokeStyle = `rgba(190,225,245,${p.a})`;
        g.beginPath();
        g.moveTo(p.x, p.y);
        g.lineTo(p.x + p.l * 0.22, p.y - p.l);
        g.stroke();
      }
      const q = t % 150;
      flash.style.opacity = q === 0 || q === 4 ? '1' : q === 2 ? '.4' : '0';
    };
  },

  /** Bolhas de luz que se misturam; uma segue o dedo */
  liquida: (k) => {
    const [c, g] = k.canvas(6);
    const cols = ['56,189,248', '94,234,212', '14,165,233', '165,243,252'];
    const bs = Array.from({ length: 7 }, (_, i) => ({ p: i * 1.3, sx: 0.6 + Math.random() * 0.8, sy: 0.5 + Math.random() * 0.8, col: cols[i % 4] }));
    let fx = 0.5;
    let fy = 0.5;
    return () => {
      const { t } = k;
      g.clearRect(0, 0, c.width, c.height);
      g.globalCompositeOperation = 'lighter';
      fx += (k.mx - fx) * 0.06;
      fy += (k.my - fy) * 0.06;
      for (const b of bs) k.blob(g, c.width * (0.5 + 0.38 * Math.sin(t * 0.006 * b.sx + b.p)), c.height * (0.5 + 0.36 * Math.cos(t * 0.007 * b.sy + b.p * 1.7)), c.width * 0.2, `rgba(${b.col},.42)`);
      k.blob(g, fx * c.width, fy * c.height, c.width * 0.16, 'rgba(165,243,252,.45)');
      g.globalCompositeOperation = 'source-over';
    };
  },

  /** Pontos ligados por fios, que se afastam do dedo */
  constelacao: (k) => {
    const [c, g] = k.canvas(1);
    const P = Array.from({ length: Math.max(14, Math.min(90, Math.round((c.width * c.height) / 11000))) }, () => ({ x: Math.random() * c.width, y: Math.random() * c.height, vx: (Math.random() - 0.5) * 0.9, vy: (Math.random() - 0.5) * 0.9 }));
    return () => {
      g.clearRect(0, 0, c.width, c.height);
      const px = k.mx * c.width;
      const py = k.my * c.height;
      for (const p of P) {
        p.x += p.vx;
        p.y += p.vy;
        if (p.x < 0 || p.x > c.width) p.vx *= -1;
        if (p.y < 0 || p.y > c.height) p.vy *= -1;
        const dx = p.x - px;
        const dy = p.y - py;
        const dd = Math.hypot(dx, dy) || 1;
        if (dd < 140) {
          p.x += (dx / dd) * 2;
          p.y += (dy / dd) * 2;
        }
      }
      g.lineWidth = 1;
      for (let i = 0; i < P.length; i++)
        for (let j = i + 1; j < P.length; j++) {
          const d = Math.hypot(P[i]!.x - P[j]!.x, P[i]!.y - P[j]!.y);
          if (d < 150) {
            g.strokeStyle = `rgba(125,211,252,${0.45 * (1 - d / 150)})`;
            g.beginPath();
            g.moveTo(P[i]!.x, P[i]!.y);
            g.lineTo(P[j]!.x, P[j]!.y);
            g.stroke();
          }
        }
      g.fillStyle = 'rgba(200,240,255,.9)';
      for (const p of P) {
        g.beginPath();
        g.arc(p.x, p.y, 2, 0, 7);
        g.fill();
      }
    };
  },

  /** Ondas cheias de cor subindo da parte de baixo */
  oceano: (k) => {
    const [c, g] = k.canvas(3);
    const waves: [string, number, number][] = [
      ['14,116,144', 0.55, 0.34],
      ['8,145,178', 0.45, 0.44],
      ['56,189,248', 0.35, 0.54],
      ['94,234,212', 0.28, 0.66],
      ['165,243,252', 0.18, 0.78],
    ];
    return () => {
      const { t } = k;
      const W = c.width;
      const H = c.height;
      g.clearRect(0, 0, W, H);
      waves.forEach(([col, a, base], i) => {
        g.beginPath();
        g.moveTo(0, H);
        for (let x = 0; x <= W; x += 4) g.lineTo(x, H * base + Math.sin(x * 0.018 + t * (0.03 + i * 0.006) + i) * H * 0.05 + Math.sin(x * 0.007 - t * 0.02 + i * 2) * H * 0.04);
        g.lineTo(W, H);
        g.closePath();
        const gr = g.createLinearGradient(0, H * (base - 0.1), 0, H);
        gr.addColorStop(0, `rgba(${col},${a})`);
        gr.addColorStop(1, `rgba(${col},0)`);
        g.fillStyle = gr;
        g.fill();
      });
    };
  },
};
