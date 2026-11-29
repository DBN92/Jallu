import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SystemsService, parseStamp } from '../src/modules/systems/systems.service';
import { makeApp, type TestCtx } from './helpers';

let ctx: TestCtx;
afterEach(async () => ctx?.app.close());

describe('Sistemas', () => {
  it('no ar, lento, fora (aviso após 3 falhas e quando volta) e consumo do serviço', async () => {
    let t = Date.parse('2026-11-29T12:00:00Z');
    let mode: 'ok' | 'slow' | 'down' = 'ok';
    let cpuNs = 10e9;
    const fetcher = (async () => {
      if (mode === 'down') throw new Error('ECONNREFUSED');
      t += mode === 'slow' ? 2000 : 120; // tempo de resposta
      return new Response('ok', { status: 200 });
    }) as unknown as typeof fetch;
    const show = async (unit: string) => {
      expect(unit).toBe('beemash');
      cpuNs += 6e9; // 6 s de processador por minuto = 10%
      return { LoadState: 'loaded', ActiveState: 'active', SubState: 'running', ActiveEnterTimestamp: '@1764400000', NRestarts: '2', MemoryCurrent: String(180 * 1024 * 1024), CPUUsageNSec: String(cpuNs), TasksCurrent: '11' };
    };
    const svc = new SystemsService(mkdtempSync(join(tmpdir(), 'sys-')), fetcher, show, () => t);
    const sent: string[] = [];
    svc.notify = (title) => sent.push(title);
    const s = svc.save({ name: 'BeeMash', emoji: '🐝', url: 'https://beemash.app', unit: 'beemash.service' });
    expect(s.unit).toBe('beemash');
    await svc.checkAll();
    t += 60_000;
    await svc.checkAll();
    let st = svc.status()[0]!;
    expect(st.state).toBe('ok');
    expect(st.latencyMs).toBe(120);
    expect(st.service).toMatchObject({ active: true, sub: 'running', restarts: 2, memBytes: 180 * 1024 * 1024, tasks: 11, since: new Date(1764400000 * 1000).toISOString() });
    expect(st.service!.cpuPct).toBeCloseTo(10, 0);

    mode = 'slow';
    t += 60_000;
    await svc.checkAll();
    expect(svc.status()[0]!.state).toBe('slow');

    mode = 'down';
    for (let i = 0; i < 3; i++) {
      t += 60_000;
      await svc.checkAll();
    }
    st = svc.status()[0]!;
    expect(st.state).toBe('down');
    expect(st.error).toBe('não foi possível conectar');
    expect(st.downSince).not.toBeNull();
    expect(sent).toEqual(['BeeMash fora do ar']);

    mode = 'ok';
    t += 60_000;
    await svc.checkAll();
    expect(svc.status()[0]!.state).toBe('ok');
    expect(sent).toEqual(['BeeMash fora do ar', 'BeeMash voltou']);
    // 30 dias e 24 h: hoje com 8 verificações (1 ao salvar), 3 fora
    st = svc.status()[0]!;
    expect(st.uptime30).toHaveLength(30);
    expect(st.uptime30.at(-1)!.pct).toBeCloseTo((5 / 8) * 100, 0);
    expect(st.latency24).toHaveLength(144);
    expect(st.latency24.some((v) => v !== null)).toBe(true);
  });

  it('lê a hora do systemd nos dois formatos', () => {
    expect(parseStamp('@1764400000')).toBe(1764400000000);
    expect(parseStamp('Sat 2026-11-28 21:03:44 -03')).toBe(Date.parse('2026-11-28T21:03:44-03:00'));
    expect(parseStamp('n/a')).toBeNaN();
  });

  it('cadastro pelos Ajustes (admin) e situação pela API', async () => {
    ctx = await makeApp({}, { login: true, systemsFetch: (async () => new Response('ok', { status: 200 })) as unknown as typeof fetch });
    const bad = await ctx.inject('PUT', '/api/systems', { name: 'X', url: 'ftp://x', unit: '' });
    expect(bad.status).toBe(400);
    const badUnit = await ctx.inject('PUT', '/api/systems', { name: 'X', url: '', unit: 'beemash; rm -rf /' });
    expect(badUnit.status).toBe(400);
    const saved = (await ctx.inject('PUT', '/api/systems', { name: 'BeeMash', emoji: '🐝', url: 'https://beemash.app', unit: '' })).json;
    expect(saved).toMatchObject({ name: 'BeeMash', url: 'https://beemash.app', unit: null });
    await new Promise((r) => setTimeout(r, 50));
    const list = (await ctx.inject('GET', '/api/systems')).json;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: 'BeeMash', state: 'ok' });
    expect((await ctx.inject('DELETE', `/api/systems/${saved.id}`)).status).toBe(200);
    expect((await ctx.inject('GET', '/api/systems')).json).toHaveLength(0);
  });
});
