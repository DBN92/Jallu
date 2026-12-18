/** Mede a fluidez de uma animação pelos intervalos entre quadros (ms). */
export class FrameMeter {
  private last = 0;
  private n = 0;
  private total = 0;
  private worst = 0;
  private slow = 0;

  push(now: number) {
    const dt = this.last ? now - this.last : 0;
    this.last = now;
    if (dt <= 0 || dt > 2000) return; // primeiro quadro, ou a tela ficou oculta
    this.n++;
    this.total += dt;
    if (dt > this.worst) this.worst = dt;
    if (dt > 50) this.slow++;
  }

  /** null se durou pouco demais para dizer algo */
  summary(): { fps: number; worst: number; slowPct: number } | null {
    if (this.total < 1000) return null;
    return { fps: Math.round((this.n * 1000) / this.total), worst: Math.round(this.worst), slowPct: Math.round((this.slow / this.n) * 1000) / 10 };
  }
}

/** Resolução do desenho: baixa um degrau quando o aparelho não acompanha (média acima de ~24 ms por quadro). */
export class AdaptiveScale {
  private n = 0;
  private sum = 0;

  constructor(
    public scale: number,
    private readonly min = 0.75,
  ) {}

  /** true se a resolução mudou */
  push(dtMs: number): boolean {
    if (dtMs <= 0 || dtMs > 250) return false; // engasgo isolado não é falta de placa de vídeo
    this.sum += dtMs;
    if (++this.n < 45) return false;
    const avg = this.sum / this.n;
    this.n = this.sum = 0;
    if (avg <= 24 || this.scale <= this.min) return false;
    this.scale = Math.max(this.min, this.scale * 0.75);
    return true;
  }
}
