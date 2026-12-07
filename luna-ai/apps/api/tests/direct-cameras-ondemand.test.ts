import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DirectCamerasService } from '../src/modules/cameras/direct.service';
import type { Db } from '../src/lib/db';

// ffmpeg instalado pela Luna (runtime/ffmpeg) — sem ele, os testes são pulados
const FF = resolve(__dirname, '../../../runtime/ffmpeg/ffmpeg');
const ID = 'camera.luna_abc123';

// Câmera sintética: o próprio ffmpeg gera o vídeo (sem rede)
const synthetic = () => ['-re', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=10'];

const db = {
  directCamera: {
    findUnique: async () => ({ id: 'abc123', name: 'Teste', url: 'rtsp://10.0.0.1/x', username: null, password: null, transport: 'udp', onvifPort: null, gestureZone: null }),
  },
} as unknown as Db;

type Internals = {
  sessions: Map<string, { proc: { spawnargs: string[] }; hlsUsed: number; lastUsed: number }>;
  starting: Map<string, Promise<unknown>>;
  sweep(): void;
};
const inner = (svc: DirectCamerasService) => svc as unknown as Internals;
const args = (svc: DirectCamerasService) => inner(svc).sessions.get(ID)!.proc.spawnargs.join(' ');

describe.skipIf(!existsSync(FF))('câmeras diretas: saídas sob demanda', () => {
  let svc: DirectCamerasService;
  afterEach(async () => svc?.close());

  it('foto não liga o vídeo H.264; vídeo e gestos ligam só quando pedidos, numa conexão só', async () => {
    svc = new DirectCamerasService(db, FF, synthetic);

    const snap = await svc.snapshot(ID);
    expect(snap.headers.get('content-type')).toBe('image/jpeg');
    expect(args(svc)).not.toContain('libx264');
    expect(args(svc)).not.toContain('gesture.jpg');

    await svc.startStream(ID);
    expect(args(svc)).toContain('libx264');
    expect(args(svc)).not.toContain('gesture.jpg');
    expect((await svc.hlsFile(ID, 'index.m3u8')).status).toBe(200);

    await svc.gestureFrame(ID);
    expect(args(svc)).toContain('libx264'); // continua assistindo
    expect(args(svc)).toContain('gesture.jpg');
    expect(inner(svc).sessions.size).toBe(1);
  }, 60_000);

  it('desliga o vídeo quando ninguém assiste mais, mas continua entregando fotos', async () => {
    svc = new DirectCamerasService(db, FF, synthetic);
    await svc.startStream(ID);
    expect(args(svc)).toContain('libx264');

    inner(svc).sessions.get(ID)!.hlsUsed = Date.now() - 60_000; // vídeo parado há 1 min, fotos ainda pedidas
    inner(svc).sweep();
    await inner(svc).starting.get(ID);

    expect(args(svc)).not.toContain('libx264');
    expect((await svc.snapshot(ID)).status).toBe(200);
    await expect(svc.hlsFile(ID, 'index.m3u8')).rejects.toThrow();
  }, 60_000);

  it('pedidos simultâneos durante a troca de saídas não falham', async () => {
    svc = new DirectCamerasService(db, FF, synthetic);
    await svc.snapshot(ID);
    const results = await Promise.all([svc.snapshot(ID), svc.startStream(ID), svc.snapshot(ID), svc.gestureFrame(ID)]);
    expect(results).toHaveLength(4);
    expect(inner(svc).sessions.size).toBe(1);
    expect(args(svc)).toContain('libx264');
    expect(args(svc)).toContain('gesture.jpg');
  }, 60_000);

  it('só fotos: decodifica apenas quadros-chave; com vídeo, volta ao normal', async () => {
    svc = new DirectCamerasService(db, FF, synthetic);
    await svc.snapshot(ID);
    expect(args(svc)).toContain('nokey');
    await svc.startStream(ID);
    expect(args(svc)).not.toContain('nokey');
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
