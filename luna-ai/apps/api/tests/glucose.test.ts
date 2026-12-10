import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { LuizaService } from '../src/modules/luiza/luiza.service';
import { cleanGlucose, readGlucose } from '../src/modules/luiza/glucose';
import { makeApp, type TestCtx } from './helpers';
import { testDbUrl } from './fakes';

const dirs: string[] = [];
let ctx: TestCtx | undefined;
afterEach(async () => {
  await ctx?.app.close();
  ctx = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  const db = testDbUrl().replace(/^file:/, '');
  rmSync(join(dirname(db.startsWith('/') ? db : fileURLToPath(new URL(db, import.meta.url))), 'luiza.json'), { force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'glu-'));
  dirs.push(d);
  return d;
};
const clock = (iso: string) => {
  let t = Date.parse(iso);
  const f = () => new Date(t);
  f.set = (s: string) => (t = Date.parse(s));
  return f as (() => Date) & { set: (s: string) => void };
};
const mk = (iso = '2026-12-06T13:00:00Z') => {
  const now = clock(iso);
  const lz = new LuizaService(tmp(), 'America/Sao_Paulo', now);
  lz.setProfile({ due: '2027-01-27' });
  const sent: { title: string; body: string; tag: string; userId?: string }[] = [];
  lz.notify = (title, body, tag, userId) => sent.push({ title, body, tag, userId });
  return { lz, now, sent };
};

describe('Glicemia: metas e números', () => {
  it('marca acima da meta pelo momento e calcula a semana', () => {
    const { lz } = mk();
    lz.setRole('mae', 'mamae');
    // 06/12 em São Paulo (UTC-3)
    lz.addGlucose({ at: '2026-12-06T09:50:00Z', value: 88, moment: 'jejum', note: null, source: 'digitado' }, 'mae');
    lz.addGlucose({ at: '2026-12-06T11:40:00Z', value: 132, moment: 'cafe', note: null, source: 'foto' }, 'mae');
    const r = lz.addGlucose({ at: '2026-12-06T12:55:00Z', value: 140, moment: 'almoco', note: 'arroz e feijão', source: 'digitado' }, 'mae');
    expect(r.item.high).toBe(true); // no limite conta como acima
    expect(r.item.label).toBe('1h após almoço');
    lz.addGlucose({ at: '2026-12-04T09:50:00Z', value: 97, moment: 'jejum', note: null, source: 'digitado' }, 'mae');
    lz.addGlucose({ at: '2026-11-20T09:50:00Z', value: 150, moment: 'jejum', note: null, source: 'digitado' }, 'mae'); // fora da semana
    const g = lz.status().glucose;
    expect(g.today.map((t) => t.entry?.value ?? null)).toEqual([88, 132, 140, null]);
    expect(g.today[3]!.remindAt).toBe('21:00');
    expect(g.today[0]!.entry!.by).toBe('Mamãe');
    expect(g.week).toMatchObject({ count: 4, inTargetPct: 50, avgFasting: 93, avgAfter: 136, above: 2, aboveText: '1 após refeição, 1 em jejum' });
    expect(g.entries).toHaveLength(5);

    // 2 horas depois: a meta muda para 120 e o nome também
    const st = lz.setGluSettings({ afterHours: 2 }).glucose;
    expect(st.today[1]!.label).toBe('2h após café');
    expect(st.today[1]!.entry!.high).toBe(true);
  });

  it('corrige e apaga uma medida', () => {
    const { lz } = mk();
    const r = lz.addGlucose({ at: null, value: 150, moment: 'cafe', note: null, source: 'foto' });
    let st = lz.updateGlucose(r.item.id, { value: 105 });
    expect(st.glucose.entries[0]).toMatchObject({ value: 105, high: false, source: 'foto' });
    st = lz.remove('glucose', r.item.id);
    expect(st.glucose.entries).toHaveLength(0);
    expect(() => lz.addGlucose({ at: '2026-12-07T13:00:00Z', value: 90, moment: 'jejum', note: null, source: 'digitado' })).toThrow(/Horário/);
  });

  it('lembra só a mamãe, uma vez, e não se já mediu', () => {
    const { lz, now, sent } = mk('2026-12-06T09:40:00Z'); // 06:40
    lz.setRole('mae', 'mamae');
    lz.setRole('pai', 'papai');
    lz.check();
    expect(sent.filter((s) => s.tag.startsWith('luiza-glicemia'))).toHaveLength(0);
    now.set('2026-12-06T09:46:00Z'); // 06:46
    lz.check();
    lz.check();
    const rem = sent.filter((s) => s.tag.startsWith('luiza-glicemia'));
    expect(rem).toHaveLength(1);
    expect(rem[0]).toMatchObject({ title: 'Hora de medir a glicemia', userId: 'mae' });
    expect(rem[0]!.body).toMatch(/jejum/);
    // Café medido antes das 08:30: sem lembrete
    now.set('2026-12-06T11:25:00Z');
    lz.addGlucose({ at: '2026-12-06T11:20:00Z', value: 120, moment: 'cafe', note: null, source: 'digitado' }, 'mae');
    now.set('2026-12-06T11:35:00Z');
    lz.check();
    expect(sent.filter((s) => s.tag === 'luiza-glicemia-cafe')).toHaveLength(0);
    // Luna ligada às 18h: não manda o lembrete velho do almoço
    now.set('2026-12-06T21:00:00Z');
    lz.check();
    expect(sent.filter((s) => s.tag === 'luiza-glicemia-almoco')).toHaveLength(0);
    // Lembrete desligado
    lz.setGluSettings({ reminders: { jantar: { on: false, at: '21:00' } } });
    now.set('2026-12-07T00:05:00Z');
    lz.check();
    expect(sent.filter((s) => s.tag === 'luiza-glicemia-jantar')).toHaveLength(0);
  });

  it('avisa o papai acima da meta só se ligado', () => {
    const { lz, sent } = mk();
    lz.setRole('mae', 'mamae');
    lz.setRole('pai', 'papai');
    lz.addGlucose({ at: null, value: 150, moment: 'almoco', note: null, source: 'digitado' }, 'mae');
    expect(sent).toHaveLength(0);
    lz.setGluSettings({ notifyPapai: true });
    lz.addGlucose({ at: null, value: 151, moment: 'almoco', note: null, source: 'digitado' }, 'mae');
    lz.addGlucose({ at: null, value: 90, moment: 'almoco', note: null, source: 'digitado' }, 'mae');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ title: 'Glicemia acima da meta', userId: 'pai' });
    expect(sent[0]!.body).toBe('151 mg/dL · 1h após almoço (meta 140). Registrado por Mamãe.');
  });
});

describe('Glicemia: leitura da foto', () => {
  it('limpa o valor lido', () => {
    expect(cleanGlucose({ valor: 132 })).toEqual({ value: 132 });
    expect(cleanGlucose({ valor: '7,3', unidade: 'mmol/L' })).toEqual({ value: 131 });
    expect(cleanGlucose({ valor: 5.5 })).toEqual({ value: 99 });
    expect(cleanGlucose({ valor: 2024 })).toEqual({ value: null });
    expect(cleanGlucose({ valor: null })).toEqual({ value: null });
  });
  it('manda só a foto para a Groq e devolve o número', async () => {
    let body: { messages: { content: { type: string }[] }[] } | null = null;
    const fetch = (async (_u: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"valor": 132, "unidade": "mg/dL"}' } }] }), { status: 200 });
    }) as unknown as typeof globalThis.fetch;
    const r = await readGlucose(Buffer.from([0xff, 0xd8, 0xff, 1]), { baseUrl: 'https://groq.test', apiKey: 'k', model: 'vision', fetch });
    expect(r).toEqual({ value: 132 });
    expect(body!.messages[0]!.content.map((c) => c.type)).toEqual(['text', 'image_url']);
    await expect(readGlucose(Buffer.from([0xff]), { baseUrl: 'x', apiKey: '', model: 'v' })).rejects.toThrow(/GROQ_API_KEY/);
  });
});

describe('Glicemia: rotas', () => {
  it('registra, corrige, ajusta metas e apaga', async () => {
    ctx = await makeApp();
    await ctx.inject('PUT', '/api/luiza/profile', { due: '2027-01-27' });
    let r = await ctx.inject('POST', '/api/luiza/glucose', { value: 148, moment: 'almoco', note: 'macarrão' });
    expect(r.status).toBe(200);
    const g = r.json.glucose.entries[0];
    expect(g).toMatchObject({ value: 148, high: true, source: 'digitado', note: 'macarrão' });
    expect((await ctx.inject('POST', '/api/luiza/glucose', { value: 900, moment: 'jejum' })).status).toBe(400);
    expect((await ctx.inject('POST', '/api/luiza/glucose', { value: 90, moment: 'lanche' })).status).toBe(400);
    r = await ctx.inject('PUT', `/api/luiza/glucose/${g.id}`, { value: 128 });
    expect(r.json.glucose.entries[0].high).toBe(false);
    r = await ctx.inject('PUT', '/api/luiza/glucose-settings', { after1h: 125, reminders: { jejum: { on: false, at: '07:00' } } });
    expect(r.json.glucose.settings).toMatchObject({ after1h: 125, reminders: { jejum: { on: false, at: '07:00' }, cafe: { on: true } } });
    expect(r.json.glucose.entries[0].high).toBe(true);
    expect((await ctx.inject('PUT', '/api/luiza/glucose-settings', { fasting: 20 })).status).toBe(400);
    r = await ctx.inject('DELETE', `/api/luiza/glucose/${g.id}`);
    expect(r.json.glucose.entries).toHaveLength(0);

    const b = 'xx';
    const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 1)]);
    const payload = Buffer.concat([Buffer.from(`--${b}\r\ncontent-disposition: form-data; name="photo"; filename="g.jpg"\r\ncontent-type: image/jpeg\r\n\r\n`), jpg, Buffer.from(`\r\n--${b}--\r\n`)]);
    const read = await ctx.app.inject({ method: 'POST', url: '/api/luiza/glucose/read', payload, headers: { cookie: ctx.cookies, 'x-csrf-token': ctx.csrf, 'content-type': `multipart/form-data; boundary=${b}` } });
    expect(read.statusCode).toBe(503);
    expect(read.body).toMatch(/GROQ_API_KEY/);
    expect((await ctx.app.inject({ method: 'POST', url: '/api/luiza/glucose', payload: { value: 90, moment: 'jejum' } })).statusCode).toBe(401);
  });
});
