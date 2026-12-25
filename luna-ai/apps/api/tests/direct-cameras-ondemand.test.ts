import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DirectCamerasService } from '../src/modules/cameras/direct.service';
import type { Db } from '../src/lib/db';

// ffmpeg instalado pela Luna (runtime/ffmpeg) — sem ele, os testes são pulados
const FF = resolve(__dirname, '../../../runtime/ffmpeg/ffmpeg');
const ID = 'camera.luna_abc123';

// Câmera sintética: vídeo já codificado, com um quadro-chave a cada 4 s como as Yoosee (sem rede)
const CLIPS = mkdtempSync(join(tmpdir(), 'luna-clips-'));
const clip = (codec: string) => join(CLIPS, `${codec}.mkv`);
const camera = (codec: string) => () => ['-re', '-stream_loop', '-1', '-use_wallclock_as_timestamps', '1', '-fflags', '+genpts+discardcorrupt', '-i', clip(codec)];
const synthetic = camera('libx264');
// Vídeo sem codificação: não cabe no repasse, então usa a conversão direta
const uncompressed = () => ['-re', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=10'];

const db = {
  directCamera: {
    findUnique: async () => ({ id: 'abc123', name: 'Teste', url: 'rtsp://10.0.0.1/x', username: null, password: null, transport: 'udp', onvifPort: null, gestureZone: null }),
  },
} as unknown as Db;

type Internals = {
  sessions: Map<string, { dir: string; proc: { pid: number; spawnargs: string[] }; live?: { exited: boolean }; hlsUsed: number; lastUsed: number }>;
  starting: Map<string, Promise<unknown>>;
  sweep(): void;
};
const inner = (svc: DirectCamerasService) => svc as unknown as Internals;
const live = (svc: DirectCamerasService) => { const l = inner(svc).sessions.get(ID)!.live; return !!l && !l.exited; };
const args = (svc: DirectCamerasService) => inner(svc).sessions.get(ID)!.proc.spawnargs.join(' ');

describe.skipIf(!existsSync(FF))('câmeras diretas: saídas sob demanda', () => {
  let svc: DirectCamerasService;
  beforeAll(() => {
    for (const c of ['libx264', 'libx265'])
      execFileSync(FF, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=10', '-t', '12', '-c:v', c, '-preset', 'ultrafast', '-g', '40', '-bf', '0', ...(c === 'libx265' ? ['-x265-params', 'log-level=error:bframes=0:keyint=40'] : []), clip(c)]);
  }, 60_000);
  afterAll(() => rmSync(CLIPS, { recursive: true, force: true }));
  afterEach(async () => svc?.close());

  it('foto não liga o vídeo H.264; vídeo e gestos ligam só quando pedidos, numa conexão só', async () => {
    svc = new DirectCamerasService(db, FF, synthetic);

    const snap = await svc.snapshot(ID);
    expect(snap.headers.get('content-type')).toBe('image/jpeg');
    expect(live(svc)).toBe(false);
    expect(args(svc)).not.toContain('gesture.jpg');

    await svc.startStream(ID);
    expect(live(svc)).toBe(true);
    expect(args(svc)).not.toContain('gesture.jpg');
    expect((await svc.hlsFile(ID, 'index.m3u8')).status).toBe(200);

    await svc.gestureFrame(ID);
    expect(live(svc)).toBe(true); // continua assistindo
    expect(args(svc)).toContain('gesture.jpg');
    expect(inner(svc).sessions.size).toBe(1);
  }, 60_000);

  it('desliga o vídeo quando ninguém assiste mais, mas continua entregando fotos', async () => {
    svc = new DirectCamerasService(db, FF, synthetic);
    await svc.startStream(ID);
    expect(live(svc)).toBe(true);

    inner(svc).sessions.get(ID)!.hlsUsed = Date.now() - 60_000; // vídeo parado há 1 min, fotos ainda pedidas
    inner(svc).sweep();
    await inner(svc).starting.get(ID);

    expect(live(svc)).toBe(false);
    expect((await svc.snapshot(ID)).status).toBe(200);
    await expect(svc.hlsFile(ID, 'index.m3u8')).rejects.toThrow();
  }, 60_000);

  it('pedidos simultâneos durante a troca de saídas não falham', async () => {
    svc = new DirectCamerasService(db, FF, synthetic);
    await svc.snapshot(ID);
    const results = await Promise.all([svc.snapshot(ID), svc.startStream(ID), svc.snapshot(ID), svc.gestureFrame(ID)]);
    expect(results).toHaveLength(4);
    expect(inner(svc).sessions.size).toBe(1);
    expect(live(svc)).toBe(true);
    expect(args(svc)).toContain('gesture.jpg');
  }, 60_000);

  it('só fotos: decodifica apenas quadros-chave; com vídeo, volta ao normal', async () => {
    svc = new DirectCamerasService(db, FF, synthetic);
    await svc.snapshot(ID);
    expect(args(svc)).toContain('nokey');
    await svc.gestureFrame(ID);
    expect(args(svc)).not.toContain('nokey');
  }, 60_000);

  for (const codec of ['libx264', 'libx265'])
    it(`${codec}: o vídeo abre em menos de 3 s sem reconectar na câmera, com quadro-chave só a cada 4 s`, async () => {
      svc = new DirectCamerasService(db, FF, camera(codec));
      await svc.snapshot(ID);
      await new Promise((r) => setTimeout(r, 2500));
      const pid = inner(svc).sessions.get(ID)!.proc.pid;
      const t = Date.now();
      await svc.startStream(ID);
      const ms = Date.now() - t;
      console.log(`${codec}: vídeo em ${ms} ms`);
      expect(ms).toBeLessThan(3000);
      expect(inner(svc).sessions.get(ID)!.proc.pid).toBe(pid);
      // O trecho toca e o vídeo segue ao vivo
      const list = async () => (await svc.hlsFile(ID, 'index.m3u8')).text();
      // O iPhone recusa a lista com TARGETDURATION:0
      expect(Number((await list()).match(/TARGETDURATION:(\d+)/)![1])).toBeGreaterThanOrEqual(1);
      const first = (await list()).split('\n').filter((l) => l.endsWith('.ts'));
      expect((await svc.hlsFile(ID, first[0]!)).status).toBe(200);
      await new Promise((r) => setTimeout(r, 4000));
      const later = (await list()).split('\n').filter((l) => l.endsWith('.ts'));
      expect(later.at(-1)! > first.at(-1)!).toBe(true);
    }, 60_000);

  it('vídeo que não cabe no repasse: converte direto da câmera', async () => {
    svc = new DirectCamerasService(db, FF, uncompressed);
    await svc.startStream(ID);
    expect(args(svc)).toContain('libx264');
    expect((await svc.hlsFile(ID, 'index.m3u8')).status).toBe(200);
  }, 60_000);

  it('última foto: responde na hora, sem abrir a câmera; some quando fica velha', async () => {
    svc = new DirectCamerasService(db, FF, synthetic);
    await expect(svc.lastSnapshot(ID)).rejects.toThrow();
    expect(inner(svc).sessions.size).toBe(0);
    await svc.snapshot(ID);
    expect((await svc.lastSnapshot(ID)).headers.get('content-type')).toBe('image/jpeg');
  }, 60_000);

  it('câmera conectada que parou de mandar imagem é reaberta', async () => {
    svc = new DirectCamerasService(db, FF, synthetic);
    await svc.snapshot(ID);
    const s = inner(svc).sessions.get(ID)!;
    process.kill(s.proc.pid, 'SIGSTOP');
    const old = new Date(Date.now() - 120_000);
    (await import('node:fs')).utimesSync(join(s.dir, 'latest.jpg'), old, old);
    inner(svc).sweep();
    expect(inner(svc).sessions.size).toBe(0);
    process.kill(s.proc.pid, 'SIGCONT');
    expect((await svc.snapshot(ID)).status).toBe(200);
  }, 60_000);

  it('câmera fora do ar: depois de 3 falhas, para de tentar a cada foto', async () => {
    let opened = 0;
    svc = new DirectCamerasService(db, FF, () => (opened++, ['-i', '/nao/existe']));
    for (let i = 0; i < 6; i++) await expect(svc.snapshot(ID)).rejects.toThrow();
    expect(opened).toBe(3);
  }, 60_000);

  it('desliga tudo quando nada é pedido', async () => {
    svc = new DirectCamerasService(db, FF, synthetic);
    await svc.snapshot(ID);
    inner(svc).sessions.get(ID)!.lastUsed = Date.now() - 60_000;
    inner(svc).sweep();
    expect(inner(svc).sessions.size).toBe(0);
  }, 60_000);
});
