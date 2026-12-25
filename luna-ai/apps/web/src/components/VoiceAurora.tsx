import { useEffect, useRef } from 'react';
import type { AssistantState } from '@luna/shared';
import { auroraLayers, auroraLevel, smoothLevel, type AuroraState } from '../lib/aurora';
import { AdaptiveScale } from '../lib/frameMeter';

/**
 * Aurora: bolha de luz que muda de forma com a voz (sua ao ouvir, da Luna ao falar) e gira ao pensar.
 * Canvas em resolução moderada e animação só enquanto a conversa está aberta; parada com "Reduzir animações".
 */
export function VoiceAurora({ state, levelRef, size, onClick }: { state: AssistantState; levelRef: { current: number }; size: number; onClick: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    const el = canvas.current;
    const g = el?.getContext('2d');
    if (!el || !g) return;
    const res = new AdaptiveScale(Math.min(1.5, window.devicePixelRatio || 1));
    const c = size / 2;
    // Degradês criados uma vez: os das camadas têm raio 1 e crescem pela escala do desenho
    let fills: CanvasGradient[] = [];
    let halo: CanvasGradient | null = null;
    const resize = () => {
      el.width = el.height = Math.round(size * res.scale);
      fills = auroraLayers(size, 0, 0, 'idle').map(({ color, alpha }) => {
        const gr = g.createRadialGradient(0, 0, 0.1, 0, 0, 1.25);
        gr.addColorStop(0, `rgba(${color.join(',')},${alpha})`);
        gr.addColorStop(1, `rgba(${color.join(',')},0)`);
        return gr;
      });
      halo = g.createRadialGradient(c, c, size * 0.22, c, c, c);
      halo.addColorStop(0, 'rgba(56,189,248,0.24)');
      halo.addColorStop(1, 'rgba(56,189,248,0)');
    };
    resize();
    const calm = () => document.documentElement.classList.contains('calm-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches;
    const still = calm();
    let raf = 0;
    let lvl = 0;
    let lastReal = 0;
    let last = 0;
    let t = performance.now() / 1000;
    const draw = (now: number) => {
      const dt = last ? now - last : 1000 / 60;
      last = now;
      if (res.push(dt)) resize();
      // Depois de um engasgo a bolha continua de onde estava, em vez de pular
      const step = Math.min(dt, 50);
      t = still ? 0 : t + step / 1000;
      const real = levelRef.current;
      if (real > 0.03) lastReal = now;
      const st = stateRef.current as AuroraState;
      lvl = still ? 0.3 : smoothLevel(lvl, auroraLevel(real, st, t, now - lastReal < 1500), (step * 60) / 1000);
      const k = res.scale;
      g.setTransform(k, 0, 0, k, 0, 0);
      g.clearRect(0, 0, size, size);
      g.globalCompositeOperation = 'lighter';
      auroraLayers(size, t, lvl, st).forEach((layer, i) => {
        g.beginPath();
        layer.points.forEach(([x, y], n) => (n ? g.lineTo(x, y) : g.moveTo(x, y)));
        g.setTransform(k * layer.radius, 0, 0, k * layer.radius, k * c, k * c);
        g.fillStyle = fills[i]!;
        g.fill();
        g.setTransform(k, 0, 0, k, 0, 0);
      });
      g.globalCompositeOperation = 'source-over';
      // Halo suave em volta
      g.globalAlpha = 0.5 + lvl * 0.5;
      g.fillStyle = halo!;
      g.fillRect(0, 0, size, size);
      g.globalAlpha = 1;
      if (!still) raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [size, levelRef]);

  return (
    <button onClick={onClick} aria-label="Luna" className="voice-aurora" style={{ width: size, height: size }}>
      <canvas ref={canvas} style={{ width: size, height: size }} />
    </button>
  );
}
