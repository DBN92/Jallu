/**
 * Cursor no ar: transforma os pontos da mão (MediaPipe, 21 pontos) em cursor, pinça e arrasto.
 * Só cálculo, sem tela nem câmera (testável). Coordenadas da câmera e da tela vão de 0 a 1.
 *
 * Regras:
 * - O anel fica no ponto da pinça (entre a ponta do polegar e a do indicador).
 * - Pinça simples (fecha e abre, sem arrastar) = toque no lugar onde a pinça começou.
 *   Um piscar de um quadro só (menos de MIN_MS) não conta.
 * - Pinça + arrastar para o lado = “swipe” (direita liga, esquerda desliga).
 */
export interface Pt {
  x: number;
  y: number;
}

export type AirEvent = { type: 'tap'; x: number; y: number } | { type: 'swipe'; dir: 'left' | 'right'; x: number; y: number };

export interface AirFrame {
  /** Há mão na imagem agora */
  hand: boolean;
  x: number;
  y: number;
  pinch: boolean;
  /** 0–1: anel da pinça (completa assim que a pinça é firme) */
  progress: number;
  /** Onde a pinça começou (para o rastro do arrasto) */
  from: Pt | null;
}

export const AIR = {
  /** Pinça mais curta que isso é tremida do reconhecedor, não conta */
  minMs: 90,
  /** Distância polegar–indicador dividida pelo tamanho da mão: abaixo disso é pinça; acima de OFF soltou */
  pinchOn: 0.3,
  pinchOff: 0.45,
  /** Arrasto mínimo (fração da largura da tela) */
  swipe: 0.1,
  /** Sem ver a mão por mais que isso: cancela a pinça */
  lostMs: 400,
  /** Área da câmera que vira a tela inteira (a mão não precisa ir até a borda da imagem) */
  box: { x0: 0.2, x1: 0.8, y0: 0.15, y1: 0.7 },
};

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Distância da pinça em relação ao tamanho da mão (pulso → base do dedo médio): não muda com a distância da câmera */
export function pinchRatio(pts: Pt[]): number {
  const size = dist(pts[0]!, pts[9]!);
  return size > 0 ? dist(pts[4]!, pts[8]!) / size : 1;
}

/** Ponto da câmera → ponto da tela. A câmera da frente é espelho: mão para a direita = cursor para a direita */
export function toScreen(p: Pt, box = AIR.box): Pt {
  return { x: clamp01((1 - p.x - box.x0) / (box.x1 - box.x0)), y: clamp01((p.y - box.y0) / (box.y1 - box.y0)) };
}

/** Filtro “one euro”: parado fica firme, rápido acompanha sem atraso */
export class OneEuro {
  private x: number | null = null;
  private dx = 0;
  private t = 0;
  constructor(
    private minCutoff = 1.2,
    private beta = 8,
    private dCutoff = 1,
  ) {}
  private static alpha(cutoff: number, dt: number) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }
  reset() {
    this.x = null;
  }
  next(v: number, now: number): number {
    if (this.x === null) {
      this.x = v;
      this.t = now;
      return v;
    }
    const dt = Math.max(0.001, (now - this.t) / 1000);
    this.t = now;
    const ad = OneEuro.alpha(this.dCutoff, dt);
    this.dx = ad * ((v - this.x) / dt) + (1 - ad) * this.dx;
    const a = OneEuro.alpha(this.minCutoff + this.beta * Math.abs(this.dx), dt);
    this.x = a * v + (1 - a) * this.x;
    return this.x;
  }
}

export class AirCursor {
  private fx = new OneEuro();
  private fy = new OneEuro();
  private pos: Pt = { x: 0.5, y: 0.5 };
  private pinched = false;
  private start: { t: number; p: Pt } | null = null;
  private done = false;
  private seenAt = Number.NEGATIVE_INFINITY;
  private hand = false;

  /** Um quadro da câmera: pontos da mão (ou null sem mão) → estado do cursor e, às vezes, uma ação */
  push(pts: Pt[] | null, now: number): { frame: AirFrame; event: AirEvent | null } {
    let event: AirEvent | null = null;
    if (!pts || pts.length < 21) {
      if (now - this.seenAt > AIR.lostMs) {
        this.hand = false;
        this.release();
        this.fx.reset();
        this.fy.reset();
      }
      return { frame: this.frame(now), event };
    }
    this.seenAt = now;
    this.hand = true;
    const raw = toScreen({ x: (pts[4]!.x + pts[8]!.x) / 2, y: (pts[4]!.y + pts[8]!.y) / 2 });
    this.pos = { x: this.fx.next(raw.x, now), y: this.fy.next(raw.y, now) };

    const r = pinchRatio(pts);
    const pinchNow = this.pinched ? r < AIR.pinchOff : r < AIR.pinchOn;
    if (pinchNow && !this.pinched) {
      this.pinched = true;
      this.start = { t: now, p: { ...this.pos } };
      this.done = false;
    } else if (this.pinched && pinchNow && this.start && !this.done) {
      const dx = this.pos.x - this.start.p.x;
      const dy = this.pos.y - this.start.p.y;
      if (now - this.start.t >= AIR.minMs && Math.abs(dx) >= AIR.swipe && Math.abs(dx) > 1.5 * Math.abs(dy)) {
        event = { type: 'swipe', dir: dx > 0 ? 'right' : 'left', x: this.start.p.x, y: this.start.p.y };
        this.done = true;
      }
    } else if (this.pinched && !pinchNow) {
      const s = this.start;
      if (s && !this.done && now - s.t >= AIR.minMs && dist(this.pos, s.p) < AIR.swipe * 0.6) event = { type: 'tap', x: s.p.x, y: s.p.y };
      this.release();
    }
    return { frame: this.frame(now), event };
  }

  private release() {
    this.pinched = false;
    this.start = null;
    this.done = false;
  }

  private frame(now: number): AirFrame {
    return {
      hand: this.hand,
      x: this.pos.x,
      y: this.pos.y,
      pinch: this.pinched,
      progress: this.start ? Math.min(1, (now - this.start.t) / AIR.minMs) : 0,
      from: this.start && !this.done ? this.start.p : null,
    };
  }
}

/**
 * Liga o cursor só com intenção clara: mão aberta virada para o tablet, perto o bastante,
 * parada e mantida por WAKE.holdMs. Quem passa acenando ou com a mão solta no sofá não liga.
 */
export const WAKE = { holdMs: 1500, minScore: 0.75, minSize: 0.12, maxDrift: 0.05, missMs: 250 };

export class PalmWake {
  private since: number | null = null;
  private anchor: Pt | null = null;
  private lastOk = 0;

  reset() {
    this.since = null;
    this.anchor = null;
  }

  /** gesture/score do reconhecedor e os pontos da mão (0–1 na câmera); true = ligar */
  push(gesture: string | null, score: number, pts: Pt[] | null | undefined, now: number): boolean {
    const ok =
      gesture === 'open_palm' &&
      score >= WAKE.minScore &&
      !!pts &&
      pts.length >= 21 &&
      // dedos para cima (pontas acima do pulso) e mão grande o bastante na imagem
      [8, 12, 16, 20].every((i) => pts[i]!.y < pts[0]!.y) &&
      dist(pts[0]!, pts[12]!) >= WAKE.minSize;
    if (!ok) {
      if (now - this.lastOk > WAKE.missMs) this.reset();
      return false;
    }
    this.lastOk = now;
    const c = pts![9]!;
    if (!this.anchor || dist(c, this.anchor) > WAKE.maxDrift) {
      // mexeu demais (acenando, andando): recomeça a contar daqui
      this.anchor = { ...c };
      this.since = now;
      return false;
    }
    if (this.since !== null && now - this.since >= WAKE.holdMs) {
      this.reset();
      return true;
    }
    return false;
  }
}
