import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FacesService, MODELS, type FacesDeps } from '../src/modules/faces/faces.service';
import { decodeDetections, similarity } from '../src/modules/faces/engine';
import type { FilesService, PhotoEntry } from '../src/modules/files/files.service';
import { makeApp, type TestCtx } from './helpers';

let ctx: TestCtx | null = null;
afterEach(async () => {
  await ctx?.app.close();
  ctx = null;
});

/** Assinatura falsa de uma pessoa: um eixo próprio + um pouco de “ruído” */
function emb(person: number, wobble = 0) {
  const v = new Float32Array(128);
  v[person] = 1;
  v[100 + (wobble % 20)] = 0.25;
  let n = 0;
  for (const x of v) n += x * x;
  return v.map((x) => x / Math.sqrt(n));
}

/** Fotos falsas: o nome diz quem aparece (ex.: "A-B-3" = pessoas 0 e 1) */
function fakeFiles(names: string[]) {
  const photos: PhotoEntry[] = names.map((n, i) => ({ id: `${i}`.padStart(16, '0'), path: `/fotos/${n}.jpg`, name: `${n}.jpg`, folder: 'Fotos', taken: Date.parse('2025-01-01') + i * 86_400_000, fromExif: true, lat: null, lon: null, mtime: 1 }));
  return {
    photos,
    files: {
      photoList: () => photos,
      photoPath: (id: string) => photos.find((p) => p.id === id)?.path ?? null,
      folders: () => [{ path: '/fotos', label: 'Fotos', photos: true }],
      findPhotos: (o: { ids?: Set<string> }) => {
        const list = photos.filter((p) => !o.ids || o.ids.has(p.id));
        return { total: list.length, photos: list };
      },
    } as unknown as FilesService,
  };
}

function setup(names: string[], over: FacesDeps = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'rostos-'));
  // Modelos “já baixados” (o motor é falso)
  mkdirSync(join(dir, 'models'));
  for (const m of Object.values(MODELS)) writeFileSync(join(dir, 'models', m.file), 'x');
  const { files, photos } = fakeFiles(names);
  let loaded = 0;
  let released = 0;
  const deps: FacesDeps = {
    now: () => new Date('2026-03-10T15:00:00-03:00'), // de tarde
    load: () => 0.2,
    restMs: 0,
    orientationOf: async () => 1,
    decode: async (_ff, path) => ({ w: 1, h: 1, data: new Uint8Array(new TextEncoder().encode(path)) }),
    loadEngine: async () => {
      loaded++;
      return {
        faces: async (img) => {
          const who = new TextDecoder().decode(img.data).replace(/^\/fotos\/|\.jpg$/g, '').split('-');
          return who
            .filter((w) => /^[A-Z]$/.test(w))
            .map((w, i) => ({ box: [0.1 + i * 0.4, 0.1, 0.2, 0.3] as [number, number, number, number], score: 0.95, emb: emb(w.charCodeAt(0) - 65, i + Number(who.at(-1) ?? 0)) }));
        },
        release: async () => void released++,
      };
    },
    ...over,
  };
  const s = new FacesService(dir, files, () => 'ffmpeg', 'America/Sao_Paulo', deps);
  return { s, dir, photos, counts: () => ({ loaded, released }) };
}

describe('Rostos nas fotos', () => {
  it('só lê de madrugada (ou com “ler agora”) e não pesa quando o servidor está ocupado', async () => {
    const { s, counts } = setup(['A-1', 'A-2']);
    await s.tick();
    expect(s.status()).toMatchObject({ enabled: false, state: 'off', done: 0 });
    s.setOptions({ enabled: true });
    await s.idle();
    expect(s.status()).toMatchObject({ state: 'waiting', done: 0, detail: expect.stringMatching(/madrugada/) });
    expect(counts().loaded).toBe(0);

    // De madrugada lê sozinho
    const night = setup(['A-1', 'A-2'], { now: () => new Date('2026-03-10T02:30:00-03:00') });
    night.s.setOptions({ enabled: true });
    await night.s.idle();
    expect(night.s.status()).toMatchObject({ state: 'done', done: 2, total: 2 });
    expect(night.counts()).toEqual({ loaded: 1, released: 1 }); // o motor sai da memória ao terminar

    // Servidor ocupado: espera
    const busy = setup(['A-1'], { now: () => new Date('2026-03-10T02:30:00-03:00'), load: () => 64 });
    busy.s.setOptions({ enabled: true });
    await busy.s.idle();
    expect(busy.s.status()).toMatchObject({ state: 'paused', done: 0 });
  });

  it('agrupa os rostos parecidos, dá nome, junta grupos com o mesmo nome e tira foto errada', async () => {
    const { s } = setup(['A-1', 'A-2', 'A-B-3', 'B-4', 'C-5', 'D-6', 'D-7']);
    s.setOptions({ enabled: true, runNow: true });
    await s.idle();
    let st = s.status();
    expect(st).toMatchObject({ state: 'done', done: 7, faces: 8, runNow: false });
    // C aparece uma vez só: não pergunta “quem é?”
    expect(st.unknown.map((p) => p.photos)).toEqual([3, 2, 2]);
    // Acha o grupo pela foto em que aparece (A está na 1ª, B na 4ª, D na 6ª)
    const has = (photoId: string) => st.unknown.find((p) => s.person(p.id)!.sample.some((x) => x.photoId === photoId))!;
    const [a, b, d] = [has('0000000000000000'), has('0000000000000003'), has('0000000000000005')];

    expect(s.updatePerson(a!.id, { name: '  Esposa ' })).toMatchObject({ name: 'Esposa', photos: 3 });
    expect(s.updatePerson(b!.id, { name: 'Luiza' })).toMatchObject({ name: 'Luiza', photos: 2 });
    st = s.status();
    expect(st.people.map((p) => p.name)).toEqual(['Esposa', 'Luiza']);
    expect(st.unknown).toHaveLength(1);

    // “fotos da minha esposa” / as duas juntas
    expect(s.photosOf(['minha esposa'])).toMatchObject({ matched: ['Esposa'], unknown: [] });
    expect(s.photosOf(['minha esposa']).ids.size).toBe(3);
    expect([...s.photosOf(['Luiza', 'esposa']).ids]).toEqual(['0000000000000002']);
    expect(s.photosOf(['sogra'])).toMatchObject({ unknown: ['sogra'] });

    // Mesmo nome em outro grupo = a mesma pessoa (ex.: a Luiza bebê)
    expect(s.updatePerson(d!.id, { name: 'luiza' })).toMatchObject({ name: 'Luiza', photos: 4 });
    expect(s.status().people.map((p) => [p.name, p.photos])).toEqual([
      ['Luiza', 4],
      ['Esposa', 3],
    ]);

    // ✕ numa foto: sai da pessoa e não volta para ela
    const luiza = s.status().people[0]!;
    const one = s.person(luiza.id)!.sample[0]!;
    expect(s.rejectFace(one.faceId)).toBe(true);
    expect(s.person(luiza.id)!.photos).toBe(3);
    expect(s.person(luiza.id)!.sample.some((x) => x.faceId === one.faceId)).toBe(false);

    // Ignorar: some da lista
    s.updatePerson(st.unknown[0]?.id ?? luiza.id, { hidden: true });
  });

  it('guarda tudo no disco e não relê fotos que não mudaram', async () => {
    const first = setup(['A-1', 'A-2']);
    first.s.setOptions({ enabled: true, runNow: true });
    await first.s.idle();
    const id = first.s.status().unknown[0]!.id;
    first.s.updatePerson(id, { name: 'Esposa' });

    const { files } = fakeFiles(['A-1', 'A-2']);
    let loaded = 0;
    const again = new FacesService(first.dir, files, () => 'ffmpeg', 'America/Sao_Paulo', {
      now: () => new Date('2026-03-10T02:00:00-03:00'),
      load: () => 0,
      loadEngine: async () => {
        loaded++;
        throw new Error('não deveria carregar');
      },
    });
    await again.tick();
    expect(loaded).toBe(0);
    expect(again.status()).toMatchObject({ enabled: true, state: 'done', done: 2 });
    expect(again.photosOf(['esposa']).ids.size).toBe(2);
  });

  it('modelos: baixa e confere o SHA-256; arquivo adulterado não é usado', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rostos-'));
    const { files } = fakeFiles(['A-1']);
    const urls: string[] = [];
    const s = new FacesService(dir, files, () => 'ffmpeg', 'America/Sao_Paulo', {
      fetch: (async (u: string) => (urls.push(String(u)), new Response('modelo adulterado'))) as unknown as typeof fetch,
      loadEngine: async () => {
        throw new Error('não deveria carregar');
      },
      load: () => 0,
    });
    s.setOptions({ enabled: true, runNow: true });
    await s.idle();
    expect(urls[0]).toMatch(/^https:\/\/huggingface\.co\/opencv\//);
    expect(s.status()).toMatchObject({ state: 'error', detail: expect.stringMatching(/modelos/) });
  });

  it('decodifica a saída do detector e calcula o alinhamento', () => {
    const out: Record<string, Float32Array> = {};
    for (const s of [8, 16, 32]) {
      const n = (640 / s) ** 2;
      out[`cls_${s}`] = new Float32Array(n);
      out[`obj_${s}`] = new Float32Array(n);
      out[`bbox_${s}`] = new Float32Array(n * 4);
      out[`kps_${s}`] = new Float32Array(n * 10);
    }
    // Um rosto na célula (linha 5, coluna 10) da grade de 32 px, e um vizinho quase igual (some no NMS)
    const cols = 20;
    for (const [i, sc] of [
      [5 * cols + 10, 0.98],
      [5 * cols + 11, 0.93],
    ] as const) {
      out.cls_32![i] = sc;
      out.obj_32![i] = 1;
      out.bbox_32![i * 4 + 2] = Math.log(3);
      out.bbox_32![i * 4 + 3] = Math.log(4);
    }
    const faces = decodeDetections(out);
    expect(faces).toHaveLength(1);
    const f = faces[0]!;
    expect([f.x, f.y, f.w, f.h].map(Math.round)).toEqual([10 * 32 - 48, 5 * 32 - 64, 96, 128]);
    // Pontos já na posição de referência: transformação identidade
    const ref: [number, number][] = [
      [38.2946, 51.6963],
      [73.5318, 51.5014],
      [56.0252, 71.7366],
      [41.5493, 92.3655],
      [70.7299, 92.2041],
    ];
    const t = similarity(ref.map(([x, y]) => [x * 2 + 10, y * 2 + 5]));
    expect(t.a).toBeCloseTo(0.5);
    expect(t.b).toBeCloseTo(0);
  });

  it('busca da IA por pessoa (“fotos da minha esposa”) e rotas dos Ajustes', async () => {
    ctx = await makeApp();
    const tools = ctx.app.services.tools;
    const ask = (args: Record<string, unknown>) => tools.execute('find_photos', args, { userId: 'u', source: 'ai:groq', cloud: true });
    const { s } = setup(['A-1', 'A-2', 'A-B-3', 'B-4']);
    const { files } = fakeFiles(['A-1', 'A-2', 'A-B-3', 'B-4']);
    tools.setServerTools({ info: ctx.app.services.serverInfo, files, systems: ctx.app.services.systems, faces: s });

    // Ninguém com nome ainda
    expect((await ask({ people: ['esposa'] })).output).toMatchObject({ ok: false, erro: expect.stringMatching(/Ajustes › Rostos/) });
    s.setOptions({ enabled: true, runNow: true });
    await s.idle();
    s.updatePerson(s.status().unknown[0]!.id, { name: 'Esposa' });

    const r = await ask({ people: ['minha esposa'] });
    expect(r.output).toMatchObject({ ok: true, total: 3, pessoas: ['Esposa'] });
    expect(r.action).toMatchObject({ tool: 'show_photos', ok: true, summary: '3 fotos de Esposa' });
    // A IA mandou o nome na palavra de busca: entende igual
    expect((await ask({ query: 'esposa' })).output).toMatchObject({ ok: true, total: 3 });
    // Nome desconhecido: diz quem conhece
    expect((await ask({ people: ['sogra'] })).output).toMatchObject({ ok: false, erro: expect.stringMatching(/sogra.*Esposa/) });

    // Rotas: status para qualquer um logado; mudar exige administrador (o teste é admin)
    const st = await ctx.inject('GET', '/api/faces');
    expect(st.status).toBe(200);
    expect(st.json).toMatchObject({ enabled: false, state: 'off' });
    expect((await ctx.inject('GET', '/api/faces/people/zzz')).status).toBe(400);
    expect((await ctx.inject('GET', '/api/faces/people/0123456789ab')).status).toBe(404);
    expect((await ctx.inject('PUT', '/api/faces/options', { enabled: 'sim' })).status).toBe(400);
  });
});
