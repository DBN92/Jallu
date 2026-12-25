import { execFile } from 'node:child_process';
import { readFileSync, readdirSync, statfsSync } from 'node:fs';
import os from 'node:os';

export interface DiskInfo {
  mount: string;
  totalBytes: number;
  freeBytes: number;
  usedPct: number;
}
export interface ServerStatus {
  hostname: string;
  system: string;
  kernel: string;
  uptimeHours: number;
  cpu: { model: string; cores: number; usagePct: number | null; load1: number };
  memory: { totalBytes: number; availableBytes: number; usedPct: number };
  temperatureC: number | null;
  disks: DiskInfo[];
}
export interface ServiceInfo {
  name: string;
  description: string;
  state: string;
  memBytes: number | null;
  since: string | null;
}

/** Executa um programa FIXO com argumentos fixos (nunca texto vindo da IA ou do usuário) */
type Run = (cmd: string, args: string[]) => Promise<string | null>;
const run: Run = (cmd, args) => new Promise((done) => execFile(cmd, args, { timeout: 6000, maxBuffer: 4_000_000 }, (err, out) => done(err ? null : out)));

const REAL_FS = new Set(['ext2', 'ext3', 'ext4', 'xfs', 'btrfs', 'f2fs', 'vfat', 'exfat', 'ntfs', 'ntfs3', 'fuseblk', 'zfs', 'apfs', 'hfsplus']);
const read = (p: string) => {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return null;
  }
};

/**
 * Saúde do servidor e o que está rodando nele — só leitura (arquivos do /proc e /sys, systemctl
 * list-units/show). É o que a Luna usa para responder “quanto espaço livre tem?”, “o que está rodando?”.
 */
export class ServerInfoService {
  private lastCpu: { idle: number; total: number } | null = null;

  constructor(private readonly exec: Run = run) {}

  private cpuUsage(): number | null {
    const t = os.cpus().reduce(
      (acc, c) => {
        const total = Object.values(c.times).reduce((a, b) => a + b, 0);
        return { idle: acc.idle + c.times.idle, total: acc.total + total };
      },
      { idle: 0, total: 0 },
    );
    const prev = this.lastCpu;
    this.lastCpu = t;
    if (!prev || t.total <= prev.total) return null;
    return Math.round((1 - (t.idle - prev.idle) / (t.total - prev.total)) * 1000) / 10;
  }

  private temperature(): number | null {
    const vals: number[] = [];
    const scan = (dir: string, re: RegExp) => {
      try {
        for (const d of readdirSync(dir)) {
          try {
            for (const f of readdirSync(`${dir}/${d}`)) if (re.test(f)) vals.push(Number(read(`${dir}/${d}/${f}`)) / 1000);
          } catch {
            /* sem acesso */
          }
        }
      } catch {
        /* sem /sys (não é Linux) */
      }
    };
    scan('/sys/class/thermal', /^temp$/);
    scan('/sys/class/hwmon', /^temp\d+_input$/);
    const ok = vals.filter((v) => Number.isFinite(v) && v > 5 && v < 120);
    return ok.length ? Math.round(Math.max(...ok)) : null;
  }

  private disks(): DiskInfo[] {
    const out: DiskInfo[] = [];
    const seen = new Set<string>();
    for (const line of (read('/proc/mounts') ?? '').split('\n')) {
      const [dev, mount, fs] = line.split(' ');
      if (!dev || !mount || !fs || !REAL_FS.has(fs) || /^\/(proc|sys|run|snap|boot\/efi|dev)/.test(mount) || seen.has(dev)) continue;
      seen.add(dev);
      try {
        const s = statfsSync(mount.replace(/\\040/g, ' '));
        const total = s.blocks * s.bsize;
        if (total < 512 * 1024 * 1024) continue; // pequenos (boot etc.)
        const free = s.bavail * s.bsize;
        out.push({ mount: mount.replace(/\\040/g, ' '), totalBytes: total, freeBytes: free, usedPct: Math.round((1 - free / total) * 100) });
      } catch {
        /* sem acesso */
      }
    }
    return out.sort((a, b) => b.totalBytes - a.totalBytes);
  }

  status(): ServerStatus {
    const mem = read('/proc/meminfo');
    const kb = (k: string) => Number(mem?.match(new RegExp(`^${k}:\\s+(\\d+)`, 'm'))?.[1] ?? NaN) * 1024;
    const total = Number.isFinite(kb('MemTotal')) ? kb('MemTotal') : os.totalmem();
    const avail = Number.isFinite(kb('MemAvailable')) ? kb('MemAvailable') : os.freemem();
    const pretty = read('/etc/os-release')?.match(/^PRETTY_NAME="?([^"\n]+)/m)?.[1] ?? `${os.type()} ${os.release()}`;
    if (!this.lastCpu) this.cpuUsage();
    return {
      hostname: os.hostname(),
      system: pretty,
      kernel: os.release(),
      uptimeHours: Math.round((os.uptime() / 3600) * 10) / 10,
      cpu: { model: os.cpus()[0]?.model.replace(/\s+/g, ' ').trim() ?? '', cores: os.cpus().length, usagePct: this.cpuUsage(), load1: Math.round(os.loadavg()[0]! * 100) / 100 },
      memory: { totalBytes: total, availableBytes: avail, usedPct: Math.round((1 - avail / total) * 100) },
      temperatureC: this.temperature(),
      disks: this.disks(),
    };
  }

  /** Serviços rodando (systemd), com a memória de cada um, do maior para o menor */
  async services(): Promise<ServiceInfo[]> {
    const listed = await this.exec('systemctl', ['list-units', '--type=service', '--state=running', '--no-legend', '--plain', '--no-pager']);
    if (!listed) return [];
    const units = listed
      .split('\n')
      .map((l) => l.trim().split(/\s+/))
      .filter((p) => p[0]?.endsWith('.service'))
      .map((p) => ({ name: p[0]!, state: p[3] ?? 'running', description: p.slice(4).join(' ') }));
    if (!units.length) return [];
    const shown = (await this.exec('systemctl', ['show', ...units.map((u) => u.name), '--no-pager', '-p', 'Id,MemoryCurrent,ActiveEnterTimestamp'])) ?? '';
    const extra = new Map<string, { mem: number | null; since: string | null }>();
    for (const block of shown.split(/\n\s*\n/)) {
      const kv = Object.fromEntries(block.split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
      const mem = Number(kv.MemoryCurrent);
      if (kv.Id) extra.set(kv.Id, { mem: Number.isFinite(mem) && mem < 1.8e19 ? mem : null, since: kv.ActiveEnterTimestamp && kv.ActiveEnterTimestamp !== 'n/a' ? kv.ActiveEnterTimestamp : null });
    }
    return units
      .map((u) => ({ name: u.name.replace(/\.service$/, ''), description: u.description, state: u.state, memBytes: extra.get(u.name)?.mem ?? null, since: extra.get(u.name)?.since ?? null }))
      .sort((a, b) => (b.memBytes ?? 0) - (a.memBytes ?? 0));
  }

  /** Apps do ZimaOS (contêineres), se a Luna tiver permissão de ver; senão lista vazia */
  async containers(): Promise<{ name: string; status: string }[]> {
    const out = await this.exec('docker', ['ps', '--format', '{{.Names}}\t{{.Status}}']);
    if (!out) return [];
    return out
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        const [name, status] = l.split('\t');
        return { name: name ?? '', status: status ?? '' };
      });
  }
}
