import { mkdirSync, mkdtempSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FilesService } from '../src/modules/files/files.service';
import { ServerInfoService } from '../src/modules/server/server-info.service';
import { makeApp, type TestCtx } from './helpers';

let ctx: TestCtx;
afterEach(async () => ctx?.app.close());

const at = (iso: string) => new Date(iso).getTime() / 1000;

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'fotos-'));
  const fotos = join(root, 'Fotos');
  mkdirSync(join(fotos, 'Natal 2025'), { recursive: true });
  mkdirSync(join(fotos, 'Praia'), { recursive: true });
  const docs = join(root, 'Documentos');
  mkdirSync(docs, { recursive: true });
  const put = (p: string, iso: string, bytes = 10) => {
    writeFileSync(p, 'x'.repeat(bytes));
    utimesSync(p, at(iso), at(iso));
  };
  put(join(fotos, 'Natal 2025', 'IMG_001.jpg'), '2025-12-24T20:00:00');
  put(join(fotos, 'Natal 2025', 'IMG_002.jpg'), '2025-12-25T10:00:00');
  put(join(fotos, 'Praia', 'IMG_100.jpg'), '2025-01-10T15:00:00');
  put(join(fotos, '.oculta.jpg'), '2025-12-24T20:00:00');
  put(join(docs, 'Contrato aluguel.pdf'), '2026-03-01T09:00:00', 2048);
  put(join(docs, 'notas.txt'), '2026-03-02T09:00:00');
  // Link simbólico para fora da pasta liberada: nunca pode ser lido
  const fora = join(root, 'segredo');
  mkdirSync(fora);
  put(join(fora, 'senha.jpg'), '2025-12-24T21:00:00');
  symlinkSync(join(fora, 'senha.jpg'), join(fotos, 'Natal 2025', 'atalho.jpg'));
  return { root, fotos, docs };
}

describe('Servidor, arquivos e fotos (só leitura)', () => {
  it('pastas liberadas, busca de arquivos, tamanhos, fotos por data/lugar e bloqueios', async () => {
    const { fotos, docs } = setup();
    // EXIF falso: a praia tem GPS de Ubatuba
    const exif = async (p: string) => (p.includes('Praia') ? { taken: Date.parse('2025-01-10T15:00:00'), lat: -23.43, lon: -45.08 } : { taken: null, lat: null, lon: null });
    const f = new FilesService(mkdtempSync(join(tmpdir(), 'luna-')), () => null, exif);
    expect(() => f.saveFolders([{ path: '/etc', label: 'x', photos: false }])).toThrow(/não permitida/);
    expect(() => f.saveFolders([{ path: '/nao/existe', label: 'x', photos: false }])).toThrow(/não encontrada/);
    f.saveFolders([
      { path: fotos, label: 'Fotos', photos: true },
      { path: docs, label: 'Documentos', photos: false },
    ]);
    await f.reindex();
    expect(f.photoCount()).toBe(3); // ocultos e links simbólicos ficam de fora

    const natal = f.findPhotos({ from: Date.parse('2025-12-20T00:00:00'), to: Date.parse('2025-12-31T23:59:59') });
    expect(natal.photos.map((p) => p.name).sort()).toEqual(['IMG_001.jpg', 'IMG_002.jpg']);
    expect(f.photoPath('0123456789abcdef')).toBeNull();
    const ubatuba = f.findPhotos({ near: { lat: -23.44, lon: -45.07, km: 25 } });
    expect(ubatuba.photos.map((p) => p.name)).toEqual(['IMG_100.jpg']);
    expect(f.findPhotos({ query: 'natal' }).total).toBe(2);

    const contrato = await f.search({ query: 'contrato', kind: 'doc' });
    expect(contrato.hits).toEqual([expect.objectContaining({ folder: 'Documentos', name: 'Contrato aluguel.pdf', sizeBytes: 2048 })]);
    expect((await f.search({ query: 'senha' })).total).toBe(0); // o link para fora não é seguido
    const sizes = await f.sizes();
    expect(sizes.find((s) => s.folder === 'Documentos')).toMatchObject({ files: 2, totalBytes: 2058 });
  });

  it('entende o nome do disco do ZimaOS e caminhos sem barra', () => {
    expect(FilesService.resolvePath('ZimaOS-HD/Gallery')).toBe('/DATA/Gallery');
    expect(FilesService.resolvePath('/ZimaOS-HD/Gallery/')).toBe('/DATA/Gallery');
    expect(FilesService.resolvePath('Gallery')).toBe('/DATA/Gallery');
    expect(FilesService.resolvePath('/DATA/Fotos')).toBe('/DATA/Fotos');
    expect(FilesService.resolvePath('/media/HD externo')).toBe('/media/HD externo');
  });

  it('saúde do servidor e serviços (systemctl só leitura)', async () => {
    const calls: string[][] = [];
    const s = new ServerInfoService(async (cmd, args) => {
      calls.push([cmd, ...args]);
      if (args[0] === 'list-units') return 'beemash.service loaded active running BeeMash app\nluna-ai.service loaded active running Luna AI\n';
      if (args[0] === 'show') return 'Id=beemash.service\nMemoryCurrent=188743680\nActiveEnterTimestamp=Sat 2026-11-28 21:03:44 -03\n\nId=luna-ai.service\nMemoryCurrent=[not set]\nActiveEnterTimestamp=n/a\n';
      return null;
    });
    const st = s.status();
    expect(st.memory.totalBytes).toBeGreaterThan(0);
    expect(st.cpu.cores).toBeGreaterThan(0);
    const list = await s.services();
    expect(list[0]).toMatchObject({ name: 'beemash', description: 'BeeMash app', memBytes: 188743680 });
    expect(list[1]).toMatchObject({ name: 'luna-ai', memBytes: null });
    expect(calls.every((c) => c[0] === 'systemctl' && ['list-units', 'show'].includes(c[1]!))).toBe(true);
    expect(await s.containers()).toEqual([]);
  });

  it('ferramentas da IA: fotos viram miniaturas na resposta; sem pasta liberada, pede para liberar', async () => {
    ctx = await makeApp();
    const tools = ctx.app.services.tools;
    const ask = (name: string, args: Record<string, unknown> = {}) => tools.execute(name, args, { userId: 'u', source: 'ai:groq', cloud: true });
    expect((await ask('find_photos', { from: '2025-12-01', to: '2025-12-31' })).output).toMatchObject({ ok: false, erro: expect.stringMatching(/Ajustes/) });
    const { fotos } = setup();
    ctx.app.services.files.saveFolders([{ path: fotos, label: 'Fotos', photos: true }]);
    await ctx.app.services.files.reindex();
    const r = await ask('find_photos', { from: '2025-12-24', to: '2025-12-25', query: 'natal' });
    expect(r.output).toMatchObject({ ok: true, total: 2 });
    expect(r.action).toMatchObject({ tool: 'show_photos', ok: true, summary: expect.stringMatching(/^2 fotos/) });
    expect(r.action!.photos).toHaveLength(2);
    const st = (await ask('get_server_status')).output as { ok: boolean; memoria: { total_gb: number } };
    expect(st.ok).toBe(true);
    expect(st.memoria.total_gb).toBeGreaterThan(0);
    // rota da miniatura: id inventado não existe
    expect((await ctx.inject('GET', '/api/files/photo/0123456789abcdef')).status).toBe(404);
    // só administrador libera pastas; caminho de sistema é recusado
    expect((await ctx.inject('PUT', '/api/files/folders', { folders: [{ path: '/etc', label: 'x', photos: false }] })).status).toBe(400);
  });
});
