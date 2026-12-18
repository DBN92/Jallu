import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

/** Tempo sem uso fora da tela inicial até voltar sozinho para ela */
export const IDLE_HOME_MS = 60_000;

/** Algo que a pessoa ainda está usando mesmo sem tocar: campo com o cursor ou gravação/vídeo gravado tocando */
export function stillInUse(doc: Document = document): boolean {
  const a = doc.activeElement;
  if (a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement || a instanceof HTMLSelectElement || (a instanceof HTMLElement && a.isContentEditable)) return true;
  // Vídeo gravado tocando (câmera ao vivo tem duração infinita e não conta)
  return [...doc.querySelectorAll('video, audio')].some((m) => {
    const el = m as HTMLMediaElement;
    return !el.paused && !el.ended && Number.isFinite(el.duration) && el.duration > 0;
  });
}

/**
 * Fora da tela inicial, 1 minuto sem nenhum toque volta para ela (ex.: câmeras esquecidas abertas).
 * Não volta enquanto a pessoa escreve num campo ou assiste a uma gravação.
 */
export function useIdleHome(ms = IDLE_HOME_MS) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const last = useRef(Date.now());
  useEffect(() => {
    last.current = Date.now();
    if (pathname === '/') return;
    const touch = () => (last.current = Date.now());
    const evts = ['pointerdown', 'keydown', 'touchstart', 'wheel', 'input'];
    evts.forEach((e) => window.addEventListener(e, touch, { passive: true, capture: true }));
    const t = window.setInterval(() => {
      if (stillInUse()) return touch();
      if (Date.now() - last.current >= ms) navigate('/', { replace: true });
    }, 5000);
    return () => {
      window.clearInterval(t);
      evts.forEach((e) => window.removeEventListener(e, touch, { capture: true }));
    };
  }, [pathname, ms, navigate]);
}
