import { useEffect, useRef } from 'react';
import { useSettings } from '../stores/settings';
import { useWeather } from '../hooks/useWeather';
import { liveBgForWeather, type LiveBgId } from './catalog';

/**
 * Camada de fundo animado atrás dos cartões da tela inicial. Fica como primeiro filho da tela,
 * sem pegar toques (os cartões continuam respondendo normalmente). Os desenhos só são baixados
 * quando algum fundo está ligado neste aparelho.
 */
export function LiveBackground({ weatherCode, isDay, preview, fixed }: { weatherCode?: number; isDay?: boolean; preview?: LiveBgId; fixed?: boolean }) {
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
  return <div ref={ref} className={`live-bg ${strength}${fixed ? ' fix' : ''}`} aria-hidden="true" />;
}

/** Vidro fosco nos cartões: só com fundo animado ligado, a chave ligada e sem “Reduzir animações” */
export const useLiveGlass = () => useSettings((s) => s.liveBg !== 'off' && s.liveBgGlass && !s.calmMotion);

/**
 * O mesmo fundo da tela inicial em outras telas (Carro): busca o tempo só no modo “Conforme o tempo”.
 * Fica preso à tela (não rola junto) e atrás do conteúdo.
 */
export function PageLiveBackground() {
  const auto = useSettings((s) => s.liveBg === 'auto');
  return auto ? <WeatherLiveBackground /> : <LiveBackground fixed />;
}
function WeatherLiveBackground() {
  const { data } = useWeather('home');
  return <LiveBackground fixed weatherCode={data?.current.weatherCode} isDay={data?.current.isDay} />;
}
