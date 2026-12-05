import { useEffect, useRef } from 'react';
import { useSettings } from '../stores/settings';
import { liveBgForWeather, type LiveBgId } from './catalog';

/**
 * Camada de fundo animado atrás dos cartões da tela inicial. Fica como primeiro filho da tela,
 * sem pegar toques (os cartões continuam respondendo normalmente). Os desenhos só são baixados
 * quando algum fundo está ligado neste aparelho.
 */
export function LiveBackground({ weatherCode, isDay, preview }: { weatherCode?: number; isDay?: boolean; preview?: LiveBgId }) {
  const choice = useSettings((s) => s.liveBg);
  const strength = useSettings((s) => s.liveBgStrength);
  const calm = useSettings((s) => s.calmMotion);
  const ref = useRef<HTMLDivElement>(null);
  const id: LiveBgId | null = preview ?? (choice === 'off' ? null : choice === 'auto' ? liveBgForWeather(weatherCode, isDay) : choice);

  useEffect(() => {
    const box = ref.current;
    if (!box || !id) return;
    const host = (box.parentElement ?? box) as HTMLElement;
    const still = calm || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
    let stop: (() => void) | null = null;
    let alive = true;
    let size = '';
    const run = () =>
      void import('./engines').then(({ startLiveBg }) => {
        if (!alive) return;
        stop?.();
        stop = startLiveBg(id, { box, host, still });
      });
    // Recomeça quando a tela muda de tamanho (girar o tablet)
    const ro = new ResizeObserver(() => {
      const s = `${box.clientWidth}x${box.clientHeight}`;
      if (s === size || !box.clientWidth) return;
      size = s;
      run();
    });
    ro.observe(box);
    return () => {
      alive = false;
      ro.disconnect();
      stop?.();
    };
  }, [id, calm]);

  if (!id) return null;
  return <div ref={ref} className={`live-bg ${strength}`} aria-hidden="true" />;
}
