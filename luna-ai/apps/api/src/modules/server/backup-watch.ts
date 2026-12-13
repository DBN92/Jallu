import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** O que o scripts/backup.mjs grava em <dados>/backup-status.json depois de cada cópia */
export interface BackupStatus {
  ok: boolean;
  error: string | null;
  dest: string | null;
  at: string;
  lastOk: string | null;
  day?: string;
  files?: number;
  bytes?: number;
  mirrored?: number;
  kept?: number;
  keepDays?: number;
  /** dia mais antigo guardado (AAAA-MM-DD) */
  oldest?: string;
  /** hoje + todas as fotos/anexos guardados */
  sizeBytes?: number;
  freeBytes?: number | null;
  totalBytes?: number | null;
}

const HOUR = 3_600_000;

/**
 * Vigia a cópia de segurança diária (feita pelo timer luna-backup, fora da Luna). Avisa no app da Luna
 * se a última cópia falhou ou se faz mais de 36 h sem cópia boa — uma vez por problema.
 * Sem o arquivo de status a cópia não foi configurada e não há o que vigiar.
 */
export class BackupWatch {
  notify: (title: string, body: string, tag: string) => void = () => undefined;
  private timer: NodeJS.Timeout | null = null;
  private warned: string | null = null;

  constructor(
    private readonly dataDir: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  status(): (BackupStatus & { stale: boolean }) | null {
    const f = join(this.dataDir, 'backup-status.json');
    if (!existsSync(f)) return null;
    try {
      const s = JSON.parse(readFileSync(f, 'utf8')) as BackupStatus;
      const last = s.lastOk ? Date.parse(s.lastOk) : 0;
      return { ...s, stale: this.now().getTime() - last > 36 * HOUR };
    } catch {
      return null;
    }
  }

  check() {
    const s = this.status();
    if (!s) return;
    let key: string | null = null;
    let body = '';
    if (!s.ok) {
      key = `fail:${s.at.slice(0, 10)}`;
      body = s.error ?? 'Erro desconhecido.';
    } else if (s.stale) {
      key = `stale:${s.lastOk}`;
      body = 'O servidor ficou desligado na hora da cópia ou o timer parou. Rode: sudo bash scripts/backup-setup.sh --agora';
    }
    if (!key) {
      this.warned = null;
      return;
    }
    if (this.warned === key) return;
    this.warned = key;
    const since = s.lastOk ? ` Última cópia boa: ${new Date(s.lastOk).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}.` : ' Ainda não houve cópia boa.';
    this.notify('Cópia de segurança com problema', `${body}${since}`, 'backup');
  }

  start(everyMs = HOUR) {
    this.stop();
    this.timer = setInterval(() => this.check(), everyMs);
    this.timer.unref?.();
    setTimeout(() => this.check(), 5 * 60_000).unref?.();
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
