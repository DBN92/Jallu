/**
 * Fluidez: enquanto algo desliza na tela, o trabalho pesado (reconhecer gestos, que roda na mesma
 * thread do desenho) espera; e quando o aparelho não acompanha o fundo animado, os efeitos caros saem.
 */
import { voiceOpen } from './voiceScreen';

const CALM_MS = 350;
let movedAt = -Infinity;
let touchAt = -Infinity;

/** Só observa (passivo): nunca segura o toque nem a rolagem. */
export function watchMotion() {
  const o = { capture: true, passive: true } as const;
  document.addEventListener('scroll', () => (movedAt = performance.now()), o);
  document.addEventListener('pointerdown', () => (movedAt = performance.now()), o);
  document.addEventListener('touchmove', () => (movedAt = touchAt = performance.now()), o);
}

/** Algo desliza agora: um carrossel, a rolagem ou o dedo */
export const moving = (now = performance.now()) => now - movedAt < CALM_MS;
/** O dedo está arrastando */
export const dragging = (now = performance.now()) => now - touchAt < CALM_MS;

/** Espera a tela parar de deslizar, no máximo `max` ms (o gesto nunca fica esquecido). */
export async function whenCalm(max = 1500) {
  const end = performance.now() + max;
  while (moving() && performance.now() < end) await new Promise((r) => setTimeout(r, 60));
}

/** O fundo da tela inicial está tapado (descanso de tela ou conversa por voz)? */
export const covered = () => voiceOpen() || document.documentElement.classList.contains('ambient-on');

/* ---------- efeitos conforme o aparelho ---------- */

/** 0 = tudo · 1 = sem desfoque nos cartões · 2 = também o fundo animado mais lento */
export type FxLevel = 0 | 1 | 2;
const KEY = 'luna.fluidez';
const KEEP_MS = 7 * 86_400_000; // depois disso tenta de novo com tudo ligado

export function readFx(now = Date.now()): FxLevel {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { level?: number; at?: number } | null;
    if (v && (v.level === 1 || v.level === 2) && now - (v.at ?? 0) < KEEP_MS) return v.level;
  } catch {
    /* sem armazenamento: começa com tudo */
  }
  return 0;
}

export function saveFx(level: FxLevel, now = Date.now()) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ level, at: now }));
  } catch {
    /* vale só agora */
  }
}

/** Desce um degrau depois de duas medições ruins seguidas (uma só pode ser um engasgo passageiro). */
export class FxGovernor {
  private bad = 0;
  constructor(public level: FxLevel) {}

  /** true se o nível mudou */
  push(m: { fps: number; slowPct: number }): boolean {
    this.bad = m.fps < 50 || m.slowPct > 5 ? this.bad + 1 : 0;
    if (this.bad < 2 || this.level === 2) return false;
    this.bad = 0;
    this.level = (this.level + 1) as FxLevel;
    return true;
  }
}
