import { useEffect, useRef } from 'react';
import { useSettings } from '../stores/settings';
import { useWeather } from '../hooks/useWeather';
import { liveBgForWeather, type LiveBgId } from './catalog';
import { diag } from '../lib/diag';
import { FrameMeter } from '../lib/frameMeter';
import { FxGovernor, readFx, saveFx } from '../lib/smooth';

/** Mede a fluidez da tela inicial em janelas de 10 s e anota no diagnóstico de vez em quando */
const WINDOW_MS = 10_000;
const REPORT_MS = 10 * 60_000;
let reportedAt = -Infinity;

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
    const fx = new FxGovernor(readFx());
    const lite = () => document.documentElement.classList.toggle('fx-lite', fx.level >= 1);
    lite();
    let meter = new FrameMeter();
    let from = 0;
    let prev = 0;
    const onFrame = (now: number) => {
      // Começo da tela e volta do descanso não contam (carregar não é engasgo da animação)
      if (now - prev > 1000) {
        from = now + 3000;
        meter = new FrameMeter();
      }
      prev = now;
      if (now < from) return;
      meter.push(now);
      if (now - from < WINDOW_MS) return;
      const m = meter.summary();
      meter = new FrameMeter();
      from = now;
      if (!m) return;
      const changed = fx.push(m);
      if (changed) {
        saveFx(fx.level);
        lite();
      }
      if (changed || now - reportedAt > REPORT_MS) {
        reportedAt = now;
        diag(`painel: ${m.fps} quadros/s · pior ${m.worst} ms · ${m.slowPct}% lentos · efeitos nível ${fx.level}${changed ? ' (mudou agora)' : ''}`);
      }
    };
    const run = () =>
      void import('./engines').then(({ startLiveBg }) => {
        if (!alive) return;
        stop?.();
        stop = startLiveBg(id, { box, host, still, gap: () => (fx.level === 2 ? 66 : 33), onFrame });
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
