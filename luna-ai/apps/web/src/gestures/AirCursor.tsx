import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { create } from 'zustand';
import { Hand } from 'lucide-react';
import { useSettings } from '../stores/settings';
import { feedPresence, handNear, usePresenceStore } from '../hooks/usePresence';
import { acquireCamera, cameraAvailable, releaseCamera } from '../lib/deviceCamera';
import { errorMessage } from '../services/api';
import { AirCursor, PalmWake, type AirEvent, type AirFrame, type Pt } from './airCursor';
import { HandTracker, loadRecognizer } from './recognizer';

interface AirState {
  mode: 'off' | 'idle' | 'active';
  status: string;
  frame: AirFrame | null;
  /** Pontos da mão na imagem da câmera (desenho no canto) */
  points: Pt[] | null;
  toast: { text: string; at: number } | null;
}

export const useAir = create<AirState>(() => ({ mode: 'off', status: 'desligado', frame: null, points: null, toast: null }));

/** O cursor está em uso: as regras de gesto da câmera deste aparelho esperam */
export const airActive = () => useAir.getState().mode === 'active';

let stopRequested = false;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const IDLE_MS = 300; // procurando a mão aberta: ~3 análises por segundo
const ACTIVE_MS = 45; // apontando: o mais rápido que o aparelho conseguir (até ~20 por segundo)
const LOOK_MS = 8000; // depois de um movimento na sala, procura a mão aberta por 8 s
const REST_MS = 15000; // e devolve a câmera para a presença por pelo menos 15 s
const NO_HAND_MS = 6000; // sem mão por 6 s: os gestos desligam sozinhos
const NO_USE_MS = 12000; // mão à vista mas sem nenhuma pinça por 12 s: também desligam
const FIST_MS = 1000; // punho fechado por 1 s: desliga na hora
const AGAIN_MS = 8000; // depois de desligar, espera um pouco antes de poder ligar de novo

function toast(text: string) {
  useAir.setState({ toast: { text, at: Date.now() } });
}

let hovered: HTMLElement | null = null;
function hover(el: HTMLElement | null) {
  if (el === hovered) return;
  hovered?.classList.remove('gx-hover');
  hovered = el;
  el?.classList.add('gx-hover');
}
const targetAt = (x: number, y: number) =>
  (document.elementFromPoint(x * innerWidth, y * innerHeight) as HTMLElement | null)?.closest<HTMLElement>('.pn-key, button, a, [role="button"], label, input') ?? null;

/** Executa o toque ou o arrasto no que estiver embaixo do cursor */
function act(ev: AirEvent) {
  const el = targetAt(ev.x, ev.y);
  const key = el?.closest<HTMLElement>('.pn-key');
  const name = key?.querySelector('b')?.textContent?.trim() || 'Aparelho';
  const tell = (k: HTMLElement, fallback: string) => setTimeout(() => toast(`${name} ${k.querySelector(':scope > span')?.textContent?.trim() || fallback}`), 700);
  if (ev.type === 'tap') {
    if (!el) return;
    el.click();
    if (key) tell(key, key.classList.contains('on') ? 'desligado' : 'ligado');
    return;
  }
  if (!key) return toast('Arraste em cima de uma luz ou aparelho');
  const want = ev.dir === 'right';
  if (key.classList.contains('on') === want) return toast(`${name} já está ${want ? 'ligado' : 'desligado'}`);
  key.click();
  tell(key, want ? 'ligado' : 'desligado');
}

/**
 * Cursor no ar (Ajustes › Gestos). A câmera da frente fica com a presença do app; quando alguém se
 * mexe na sala, a página pega a câmera por alguns segundos procurando a mão aberta. Com a mão aberta
 * parada por 1,5 s, o cursor liga; desliga com punho fechado, 6 s sem mão ou 12 s sem pinça.
 * Tudo roda no aparelho.
 */
export function useAirCursor(enabled: boolean) {
  const on = useSettings((s) => s.airCursor) && enabled && cameraAvailable();

  useEffect(() => {
    if (!on) {
      useAir.setState({ mode: 'off', status: 'desligado', frame: null, points: null });
      return;
    }
    let alive = true;
    let video: HTMLVideoElement | null = null;
    let mode: 'idle' | 'active' = 'idle';
    let lookUntil = 0;
    let nextLook = 0;
    let lastHand = 0;
    let tracker = new HandTracker();
    let cursor = new AirCursor();
    const palm = new PalmWake();
    let lastUse = 0;
    let fistSince = 0;
    let wakeAfter = 0;
    const status = (s: string) => useAir.getState().status !== s && useAir.setState({ status: s });
    // A presença do app vigia a câmera; sem ela (navegador), a página segura a câmera direto
    const byApp = () => usePresenceStore.getState().status.includes('pelo app');

    const drop = () => {
      if (!video) return;
      video = null;
      releaseCamera();
    };
    const grab = async () => {
      if (video && (video.srcObject as MediaStream | null)?.active) return video;
      if (video) video = null; // a câmera foi fechada (tela apagada): pede de novo
      try {
        video = await acquireCamera();
        if (!alive) drop();
      } catch (err) {
        status(`sem câmera: ${errorMessage(err)}`);
        await sleep(5000);
      }
      return video;
    };
    const stop = (why: string) => {
      mode = 'idle';
      hover(null);
      useAir.setState({ mode: 'idle', frame: null, points: null });
      lookUntil = 0;
      nextLook = Date.now() + 5000;
      wakeAfter = Date.now() + AGAIN_MS;
      palm.reset();
      if (why) toast(why);
    };
    const unsub = usePresenceStore.subscribe((s, prev) => {
      const now = Date.now();
      if (s.seenAt !== prev.seenAt && mode === 'idle' && now >= nextLook && now >= lookUntil) lookUntil = now + LOOK_MS;
    });

    (async () => {
      useAir.setState({ mode: 'idle' });
      try {
        status('carregando o reconhecedor…');
        await loadRecognizer();
      } catch (err) {
        status(errorMessage(err));
        return;
      }
      while (alive) {
        const pres = usePresenceStore.getState();
        if (document.visibilityState !== 'visible' || pres.sleeping) {
          if (mode === 'active') stop('');
          drop();
          status('pausado (tela apagada)');
          await sleep(1000);
          continue;
        }
        if (stopRequested) {
          stopRequested = false;
          if (mode === 'active') stop('Gestos desligados');
        }
        const now = Date.now();
        if (mode === 'idle' && byApp() && now >= lookUntil) {
          if (video) {
            drop();
            nextLook = now + REST_MS;
          }
          status('esperando alguém se mexer na frente do tablet');
          await sleep(500);
          continue;
        }
        const v = await grab();
        if (!v || v.readyState < 2) {
          await sleep(300);
          continue;
        }
        feedPresence(v); // a vigia do app está parada enquanto a página usa a câmera
        let d;
        try {
          d = await tracker.analyze(v);
        } catch {
          await sleep(500);
          continue;
        }
        const t = Date.now();
        if (d.box) {
          lastHand = t;
          // Mão grande na imagem = alguém bem na frente da tela (sai do descanso de tela)
          if (d.box.h >= 0.15) handNear();
          // Mão na frente da tela conta como presença (a tela não escurece enquanto aponta)
          usePresenceStore.setState({ seenAt: t });
          if (mode === 'idle') lookUntil = Math.max(lookUntil, t + 3000);
        }
        if (mode === 'idle') {
          status('procurando a mão aberta');
          if (t >= wakeAfter && palm.push(d.gesture, d.score, d.points, t)) {
            mode = 'active';
            lastHand = t;
            lastUse = t;
            fistSince = 0;
            cursor = new AirCursor();
            tracker = new HandTracker();
            useAir.setState({ mode: 'active', status: 'cursor ligado' });
          }
          await sleep(Math.max(0, IDLE_MS - (Date.now() - t)));
          continue;
        }
        const { frame, event } = cursor.push(d.points ?? null, t);
        useAir.setState({ frame, points: d.points ?? null });
        hover(frame.hand ? targetAt(frame.from?.x ?? frame.x, frame.from?.y ?? frame.y) : null);
        if (event) act(event);
        if (frame.pinch || event) lastUse = t;
        fistSince = d.gesture === 'closed_fist' ? fistSince || t : 0;
        if (fistSince && t - fistSince >= FIST_MS) stop('Gestos desligados');
        else if (t - lastHand > NO_HAND_MS) stop('Gestos desligados');
        else if (t - lastUse > NO_USE_MS) stop('Gestos desligados (sem uso)');
        await sleep(Math.max(0, ACTIVE_MS - (Date.now() - t)));
      }
    })();

    return () => {
      alive = false;
      unsub();
      hover(null);
      drop();
      useAir.setState({ mode: 'off', status: 'desligado', frame: null, points: null });
    };
  }, [on]);
}

// Ligações dos 21 pontos da mão (desenho no canto)
const BONES = [
  [0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
] as const;

function HandMini({ points, top }: { points: Pt[] | null; top: boolean }) {
  const P = (p: Pt) => [(1 - p.x) * 118, p.y * 88] as const;
  return (
    <div className={`gx-cam ${top ? 'top' : ''}`} aria-hidden="true">
      <svg viewBox="0 0 118 88">
        {points && points.length >= 21 && (
          <>
            <g className="gx-bones">
              {BONES.map(([a, b]) => {
                const [x1, y1] = P(points[a]!);
                const [x2, y2] = P(points[b]!);
                return <line key={`${a}-${b}`} x1={x1} y1={y1} x2={x2} y2={y2} />;
              })}
            </g>
            <g className="gx-joints">
              {points.map((p, i) => {
                const [cx, cy] = P(p);
                return <circle key={i} cx={cx} cy={cy} r={i === 4 || i === 8 ? 2.6 : 1.7} />;
              })}
            </g>
          </>
        )}
      </svg>
      <span>{points ? 'SUA MÃO' : 'SEM MÃO'}</span>
    </div>
  );
}

/** Camada do cursor: aviso embaixo, mão no canto, anel e rastro. Só aparece com o cursor ligado. */
export function AirCursorLayer() {
  const { mode, frame, points, toast: t } = useAir();
  useEffect(() => {
    if (!t) return;
    const id = setTimeout(() => useAir.setState({ toast: null }), 2500);
    return () => clearTimeout(id);
  }, [t]);
  if (mode !== 'active' && !t) return null;
  const R = 17;
  const C = 2 * Math.PI * R;
  const f = frame;
  const hint = !f?.hand ? 'mostre a mão para a câmera' : !f.pinch ? 'apontando · pinça para tocar' : 'solte para tocar ou arraste';
  const dragging = !!(f?.pinch && f.progress >= 1 && f.from);
  // Fora da tela inicial há a barra de baixo: o aviso e a mão vão para cima
  const top = !document.querySelector('.pn-home');
  return createPortal(
    <>
      {mode === 'active' && (
        <>
          <button type="button" className={`gx-pill ${top ? 'top' : ''}`} onClick={() => (stopRequested = true)} aria-label="Desligar gestos">
            <i>
              <Hand size={13} strokeWidth={1.8} />
            </i>
            Gestos ligados <small>· {hint}</small>
          </button>
          <HandMini points={points} top={top} />
          {dragging && f && f.from && (
            <>
              <div
                className="gx-trail"
                style={{ left: Math.min(f.from.x, f.x) * innerWidth, top: f.from.y * innerHeight - 2, width: Math.abs(f.x - f.from.x) * innerWidth }}
              />
              {Math.abs(f.x - f.from.x) > 0.02 && (
                <div className="gx-arrow" style={{ left: f.x * innerWidth + (f.x > f.from.x ? 18 : -70), top: f.from.y * innerHeight - 30 }}>
                  {f.x > f.from.x ? 'ligar →' : '← desligar'}
                </div>
              )}
            </>
          )}
          {f?.hand && (
            <div className="gx-cur" style={{ transform: `translate(${f.x * innerWidth - 22}px, ${f.y * innerHeight - 22}px)` }}>
              <svg viewBox="-22 -22 44 44">
                <circle className="rg" r={R} />
                {f.pinch && <circle className="pr" r={R} transform="rotate(-90)" strokeDasharray={`${C * f.progress} ${C}`} />}
                <circle className="dot" r={f.pinch ? 7 : 4.5} />
              </svg>
            </div>
          )}
        </>
      )}
      {t && (
        <div className="gx-toast" role="status">
          {t.text}
        </div>
      )}
    </>,
    document.body,
  );
}
