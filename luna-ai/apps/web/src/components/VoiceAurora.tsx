import { useEffect, useRef } from 'react';
import type { AssistantState } from '@luna/shared';
import { auroraLayers, auroraLevel, smoothLevel, type AuroraState } from '../lib/aurora';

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
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    el.width = el.height = Math.round(size * dpr);
    const calm = () => document.documentElement.classList.contains('calm-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches;
    let raf = 0;
    let lvl = 0;
    let lastReal = 0;
    const draw = (now: number) => {
      const still = calm();
      const t = still ? 0 : now / 1000;
      const real = levelRef.current;
      if (real > 0.03) lastReal = now;
      const st = stateRef.current as AuroraState;
      lvl = still ? 0.3 : smoothLevel(lvl, auroraLevel(real, st, t, now - lastReal < 1500));
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, size, size);
      g.globalCompositeOperation = 'lighter';
      const layers = auroraLayers(size, t, lvl, st);
      for (const layer of layers) {
        g.beginPath();
        layer.points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
        const c = size / 2;
        const gr = g.createRadialGradient(c, c, layer.radius * 0.1, c, c, layer.radius * 1.25);
        const [r, gg, b] = layer.color;
        gr.addColorStop(0, `rgba(${r},${gg},${b},${layer.alpha})`);
        gr.addColorStop(1, `rgba(${r},${gg},${b},0)`);
        g.fillStyle = gr;
        g.fill();
      }
      g.globalCompositeOperation = 'source-over';
      // Halo suave em volta
      const c = size / 2;
      const halo = g.createRadialGradient(c, c, layers[0]!.radius * 0.8, c, c, c);
      halo.addColorStop(0, `rgba(56,189,248,${0.12 + lvl * 0.12})`);
      halo.addColorStop(1, 'rgba(56,189,248,0)');
      g.fillStyle = halo;
      g.fillRect(0, 0, size, size);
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
