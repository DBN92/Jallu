import { useEffect, useRef } from 'react';
import { create } from 'zustand';
import type { DeviceDto } from '@luna/shared';
import { useDevices } from '../stores/devices';
import { useVacuumShow } from './VacuumCelebration';

/**
 * Lembrete da água do robô: a cada N dias (o servidor confere, às 19h), aparece uma janela com a
 * base esvaziando a água suja e enchendo a limpa. “Já troquei” zera a contagem; “Lembrar depois” só fecha
 * (o aviso continua no cartão do robô e no celular, uma vez por dia). Aparece depois da animação de “Casa limpa”.
 */
interface WaterState {
  queue: string[];
  due: Record<string, boolean>;
  seed: (devices: DeviceDto[]) => void;
  observe: (d: DeviceDto) => void;
  close: () => void;
}
export const useVacuumWaterShow = create<WaterState>((set, get) => ({
  queue: [],
  due: {},
  seed: (devices) => set((s) => ({ due: { ...s.due, ...Object.fromEntries(devices.filter((d) => d.vacuum).map((d) => [d.entityId, !!d.vacuum!.water?.due])) } })),
  observe: (d) => {
    if (!d.vacuum) return;
    const was = get().due[d.entityId];
    const now = !!d.vacuum.water?.due;
    set((s) => ({ due: { ...s.due, [d.entityId]: now } }));
    if (now && was === false) set((s) => ({ queue: [...s.queue.filter((q) => q !== d.entityId), d.entityId] }));
    if (!now) set((s) => ({ queue: s.queue.filter((q) => q !== d.entityId) }));
  },
  close: () => set((s) => ({ queue: s.queue.slice(1) })),
}));

/** Monta a cena e devolve a função que desenha o instante t (segundos). */
export function buildWaterScene(svg: SVGSVGElement) {
  svg.innerHTML = `<defs>
  <linearGradient id="wa-clean" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7dd3fc"/><stop offset="1" stop-color="#0284c7"/></linearGradient>
  <linearGradient id="wa-dirty" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#a8865a"/><stop offset="1" stop-color="#6b4f2e"/></linearGradient>
  <linearGradient id="wa-tank" x1="0" x2="1"><stop offset="0" stop-color="rgba(255,255,255,.16)"/><stop offset=".5" stop-color="rgba(255,255,255,.05)"/><stop offset="1" stop-color="rgba(255,255,255,.12)"/></linearGradient>
  <pattern id="wa-floor" width="40" height="40" patternUnits="userSpaceOnUse"><rect width="40" height="40" fill="#151827"/><path d="M40 0H0V40" fill="none" stroke="rgba(255,255,255,.045)"/></pattern>
  <clipPath id="wa-cl"><rect x="-17" y="-28" width="34" height="56" rx="7"/></clipPath>
  </defs>
  <rect x="14" y="14" width="332" height="222" rx="22" fill="url(#wa-floor)" stroke="rgba(255,255,255,.06)"/>
  <!-- pia (esquerda) e torneira (direita) -->
  <g id="sink"><path d="M34 196h76l-8 26H42z" fill="#2a3042" stroke="#3b4357"/><rect x="66" y="222" width="12" height="10" fill="#2a3042"/><ellipse cx="72" cy="198" rx="30" ry="4" fill="#0b0e16"/></g>
  <g id="tap"><path d="M292 40h26v12h-14v14h-12z" fill="#94a3b8"/><rect x="300" y="32" width="12" height="8" rx="2" fill="#cbd5e1"/></g>
  <path id="pour" fill="none" stroke="url(#wa-dirty)" stroke-width="5" stroke-linecap="round" opacity="0"/>
  <rect id="stream" x="295" y="66" width="6" height="0" rx="3" fill="url(#wa-clean)" opacity="0"/>
  <!-- base -->
  <g transform="translate(180 168)"><rect x="-62" y="-6" width="124" height="58" rx="14" fill="#e9ecf2"/><rect x="-62" y="38" width="124" height="14" rx="7" fill="#c3c9d4"/><circle cx="0" cy="22" r="3" fill="#34d399" id="led"/></g>
  <g id="tC"></g><g id="tD"></g>
  <g id="drops"></g><g id="spark" opacity="0"></g>
  <g id="check" opacity="0" transform="translate(180 58)"><circle r="20" fill="#34d399"/><path d="M-9 0l6 6 12-12" fill="none" stroke="#062e22" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></g>`;
  const $ = (id: string) => svg.querySelector('#' + id) as SVGElement;
  const tank = (g: SVGElement, fill: string, label: string) => {
    g.innerHTML = `<rect x="-17" y="-28" width="34" height="56" rx="7" fill="url(#wa-tank)" stroke="rgba(255,255,255,.35)" stroke-width="1.4"/>
    <g clip-path="url(#wa-cl)"><rect class="lv" x="-17" y="0" width="34" height="56" fill="${fill}"/><path class="wave" fill="${fill}"/></g>
    <rect x="-8" y="-33" width="16" height="6" rx="3" fill="#cbd5e1"/>
    <text y="-38" text-anchor="middle" font-size="9.5" font-weight="700" fill="rgba(255,255,255,.78)" font-family="Inter,system-ui">${label}</text>`;
  };
  tank($('tC'), 'url(#wa-clean)', 'limpa');
  tank($('tD'), 'url(#wa-dirty)', 'suja');
  const cl = (x: number) => Math.max(0, Math.min(1, x));
  const ease = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
  const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
  const setLevel = (g: SVGElement, lv: number, t: number, ang = 0) => {
    const lvEl = g.querySelector('.lv')!;
    const waveEl = g.querySelector('.wave')!;
    const y = 28 - lv * 52;
    lvEl.setAttribute('y', String(y));
    const w = Math.sin(t * 9) * 1.6 * (lv > 0.02 ? 1 : 0);
    waveEl.setAttribute('d', `M-20 ${y} Q-8 ${y - w} 0 ${y} T20 ${y} V${y + 4} H-20Z`);
    lvEl.setAttribute('transform', `rotate(${-ang} 0 ${y})`);
    waveEl.setAttribute('transform', `rotate(${-ang} 0 ${y})`);
  };
  const drops = $('drops');
  const dl = Array.from({ length: 10 }, (_, i) => { const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle'); c.setAttribute('r', '2'); c.setAttribute('fill', '#7dd3fc'); c.setAttribute('opacity', '0'); drops.appendChild(c); return { c, p: i / 10 }; });
  const spark = $('spark');
  for (let i = 0; i < 7; i++) { const g = document.createElementNS('http://www.w3.org/2000/svg', 'path'); g.setAttribute('d', 'M0 -6 L1.4 -1.4 L6 0 L1.4 1.4 L0 6 L-1.4 1.4 L-6 0 L-1.4 -1.4 Z'); g.setAttribute('fill', '#fff'); g.dataset.a = String(i * 0.9); spark.appendChild(g); }
  const D = { x: 208, y: 134 }, C = { x: 152, y: 134 };
  // t em segundos
  return (t: number) => {
    // 1) suja sai e despeja na pia (0.6–2.6)
    const up = ease(cl((t - 0.6) / 0.6));
    const tilt = ease(cl((t - 1.2) / 0.4)) - ease(cl((t - 2.4) / 0.4));
    const back = ease(cl((t - 2.8) / 0.6));
    const dx = lerp(lerp(D.x, 110, up), D.x, back), dy = lerp(lerp(D.y, 120, up), D.y, back);
    const ang = -100 * tilt;
    $('tD').setAttribute('transform', `translate(${dx} ${dy - 40 * Math.sin(up * Math.PI) * (1 - back)}) rotate(${ang})`);
    const dLv = 0.78 * (1 - cl((t - 1.4) / 1.0));
    setLevel($('tD'), dLv, t, ang);
    const pouring = t > 1.4 && t < 2.45;
    const mx = dx - 30, my = dy - 8;
    $('pour').setAttribute('d', `M${mx} ${my} Q${mx - 18} ${my + 20} ${72 + Math.sin(t * 20) * 2} 196`);
    $('pour').setAttribute('opacity', String(pouring ? 0.9 : 0));
    $('pour').setAttribute('stroke-width', String(pouring ? 3 + 3 * dLv : 0));
    // 2) limpa vai até a torneira e enche (3.2–5.4)
    const up2 = ease(cl((t - 3.2) / 0.6));
    const back2 = ease(cl((t - 5.2) / 0.6));
    const cx = lerp(lerp(C.x, 298, up2), C.x, back2), cy = lerp(lerp(C.y, 128, up2), C.y, back2);
    $('tC').setAttribute('transform', `translate(${cx} ${cy - 40 * Math.sin(up2 * Math.PI) * (1 - back2)})`);
    const cLv = lerp(0.12, 0.92, ease(cl((t - 3.9) / 1.2)));
    setLevel($('tC'), cLv, t);
    const filling = t > 3.85 && t < 5.15;
    $('stream').setAttribute('opacity', String(filling ? 0.95 : 0));
    $('stream').setAttribute('height', String(filling ? Math.max(0, cy - 28 - 66) : 0));
    for (const d of dl) {
      const k = ((t * 1.6 + d.p) % 1);
      d.c.setAttribute('cx', String(298 + Math.sin(d.p * 40) * 10));
      d.c.setAttribute('cy', String(66 + k * 30));
      d.c.setAttribute('opacity', String(filling ? (1 - k) * 0.8 : 0));
    }
    // 3) pronto: check e brilho (5.8+)
    const ok = ease(cl((t - 5.8) / 0.4));
    $('check').setAttribute('opacity', String(ok));
    $('check').setAttribute('transform', `translate(180 58) scale(${0.6 + 0.4 * ok})`);
    spark.setAttribute('opacity', String(1));
    Array.from(spark.children).forEach((g) => {
      const el = g as SVGElement;
      const k = cl((t - 5.9 - Number(el.dataset.a) * 0.08) / 0.8), o = Math.sin(k * Math.PI);
      const a = Number(el.dataset.a);
      el.setAttribute('opacity', String(o.toFixed(2)));
      el.setAttribute('transform', `translate(${180 + Math.cos(a) * 52} ${120 + Math.sin(a) * 34}) scale(${0.4 + o})`);
    });
    $('led').setAttribute('fill', t > 5.8 ? '#34d399' : (Math.sin(t * 8) > 0 ? '#fbbf24' : '#78350f'));
  };
}

const DURATION = 7;

export function VacuumWaterReminder() {
  const id = useVacuumWaterShow((s) => s.queue[0]);
  const close = useVacuumWaterShow((s) => s.close);
  const celebrating = useVacuumShow((s) => s.queue.length > 0);
  const device = useDevices((s) => (id ? s.devices[id] : undefined));
  const svgRef = useRef<SVGSVGElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const show = !!id && !!device && !celebrating;

  useEffect(() => {
    if (!show || !svgRef.current) return;
    const draw = buildWaterScene(svgRef.current);
    const still = document.documentElement.classList.contains('calm-motion') || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const ease = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
    const t0 = performance.now();
    let raf = 0;
    const frame = (now: number) => {
      const t = (now - t0) / 1000;
      draw(still ? DURATION : t);
      if (sheetRef.current) sheetRef.current.style.transform = `translateY(${(1 - ease(Math.min(1, still ? 1 : t / 0.45))) * 120}%)`;
      if (t < DURATION && !still) raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [show, id]);

  if (!show) return null;
  const w = device.vacuum?.water;
  const every = w?.every ?? 2;
  const done = async () => {
    const err = await useDevices.getState().vacuumWater(device.entityId, 'done');
    if (err) return;
    const after = useDevices.getState().devices[device.entityId];
    if (after) useVacuumWaterShow.getState().observe(after);
    close();
  };
  return (
    <div className="fixed inset-0 z-[72]" role="dialog" aria-modal="true" aria-label={`Hora de cuidar da água do ${device.name}`}>
      <div className="absolute inset-0" style={{ background: 'rgba(3,5,10,.55)' }} onClick={close} />
      <div
        ref={sheetRef}
        className="absolute overflow-hidden"
        style={{ left: 12, right: 12, bottom: 'max(14px, env(safe-area-inset-bottom))', maxWidth: 520, margin: '0 auto', transform: 'translateY(120%)', borderRadius: 30, background: 'linear-gradient(180deg,#171a28,#10121c)', border: '1px solid rgba(255,255,255,.08)', boxShadow: '0 20px 60px rgba(0,0,0,.6)' }}
      >
        <svg ref={svgRef} viewBox="0 0 360 250" style={{ display: 'block', width: '100%', height: 'auto' }} aria-hidden />
        <div style={{ padding: '2px 22px 20px' }}>
          <p style={{ font: '700 19px var(--font-display, Sora, sans-serif)', color: '#fff', margin: 0 }}>Hora de cuidar da água do {device.name}</p>
          <p style={{ font: '500 13.5px Sora, sans-serif', color: 'rgba(255,255,255,.6)', margin: '6px 0 0', lineHeight: 1.45 }}>
            Já faz {every === 1 ? '1 dia' : `${every} dias`} da última troca. Esvazie e lave o reservatório de <b style={{ color: '#d6b88a' }}>água suja</b> e encha o de <b style={{ color: '#7dd3fc' }}>água limpa</b>.
          </p>
          <div style={{ display: 'flex', gap: 10, marginTop: 16 }}>
            <button onClick={() => void done()} style={{ flex: 1.4, padding: 13, borderRadius: 14, background: '#a5f3fc', color: '#07202a', font: '700 15px Inter, sans-serif', border: 0 }}>
              Já troquei
            </button>
            <button onClick={close} style={{ flex: 1, padding: 13, borderRadius: 14, background: 'rgba(255,255,255,.06)', color: '#e0f2fe', font: '600 15px Inter, sans-serif', border: '1px solid rgba(255,255,255,.12)' }}>
              Lembrar depois
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
