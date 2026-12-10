import type { LiveBgId } from './catalog';

/**
 * Desenhos dos fundos (canvas). Para o tablet A9+ e a Fire TV:
 * - os suaves são desenhados pequenos (1/3 a 1/6 da tela) e esticados, o que já desfoca de graça;
 * - no máximo 30 quadros por segundo, e param quando a tela some (aba escondida);
 * - `still`: desenha um quadro só e não anima (Reduzir animações / movimento reduzido do aparelho).
 */
type Ctx = { box: HTMLElement; host: HTMLElement; still: boolean };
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
  const blob = (g: CanvasRenderingContext2D, x: number, y: number, r: number, col: string) => {
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, col);
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  };

  let t = o.still ? 240 : 0;
  const frame: Frame = BUILDERS[id]({ canvas, blob, box, get t() { return t; }, get mx() { return mx; }, get my() { return my; } });

  if (o.still) frame();
  else {
    let raf = 0;
    let last = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (now - last < 33) return;
      last = now;
      t++;
      frame();
    };
    const vis = () => {
      cancelAnimationFrame(raf);
      if (document.visibilityState === 'visible') raf = requestAnimationFrame(tick);
    };
    vis();
    document.addEventListener('visibilitychange', vis);
    cleanups.push(() => {
      cancelAnimationFrame(raf);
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
