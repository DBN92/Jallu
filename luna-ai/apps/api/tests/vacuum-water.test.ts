import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { VacuumWater } from '../src/modules/devices/vacuum-water';
import { makeApp, type TestCtx } from './helpers';

const dirs: string[] = [];
let ctx: TestCtx | undefined;
afterEach(async () => {
  await ctx?.app.close();
  ctx = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const ID = 'vacuum.robo';
const nameOf = () => 'Robô';

async function svc(start: string, file?: object) {
  const dir = mkdtempSync(join(tmpdir(), 'vac-water-'));
  dirs.push(dir);
  if (file) writeFileSync(join(dir, 'vacuum-water.json'), JSON.stringify(file));
  let now = new Date(start);
  const w = new VacuumWater(dir, 'America/Sao_Paulo', () => now);
  await w.init();
  const sent: string[] = [];
  const changed: string[] = [];
  w.notify = (title) => sent.push(title);
  w.changed = (id) => changed.push(id);
  return { w, sent, changed, dir, set: (iso: string) => (now = new Date(iso)) };
}

describe('Água do robô (a cada N dias)', () => {
  it('avisa no dia da troca às 19h e repete uma vez por dia até “Já troquei”', async () => {
    // segunda 14/12 às 18h (São Paulo) marcou a troca
    const { w, sent, changed, set, dir } = await svc('2026-12-14T21:00:00Z');
    await w.reset(ID);
    expect(w.info(ID)).toMatchObject({ count: 0, every: 2, due: false, nextDay: '2026-12-16' });
    set('2026-12-15T13:00:00Z'); // terça 10h
    await w.tick(nameOf);
    expect(w.info(ID)).toMatchObject({ count: 1, due: false });
    set('2026-12-16T21:00:00Z'); // quarta 18h: ainda cedo
    await w.tick(nameOf);
    expect(sent).toEqual([]);
    set('2026-12-16T22:05:00Z'); // quarta 19h05
    changed.length = 0;
    await w.tick(nameOf);
    await w.tick(nameOf);
    expect(sent).toEqual(['Hora de cuidar da água do Robô']);
    expect(changed).toEqual([ID]);
    expect(w.info(ID)).toMatchObject({ count: 2, due: true });
    set('2026-12-17T21:00:00Z'); // quinta 18h: não repete antes das 19h
    await w.tick(nameOf);
    expect(sent).toHaveLength(1);
    set('2026-12-17T22:30:00Z');
    await w.tick(nameOf);
    await w.tick(nameOf);
    expect(sent).toEqual(['Hora de cuidar da água do Robô', 'A água do Robô ainda precisa de troca']);
    await w.reset(ID);
    expect(w.info(ID)).toMatchObject({ count: 0, due: false, nextDay: '2026-12-19' });
    set('2026-12-18T22:30:00Z');
    await w.tick(nameOf);
    expect(sent).toHaveLength(2);
    expect(statSync(join(dir, 'vacuum-water.json')).mode & 0o777).toBe(0o600);
  });

  it('trocar o número de dias recalcula o próximo aviso', async () => {
    const { w, sent, set } = await svc('2026-12-14T21:00:00Z');
    await w.reset(ID);
    await w.setEvery(ID, 1);
    expect(w.info(ID).nextDay).toBe('2026-12-15');
    set('2026-12-15T22:30:00Z');
    await w.tick(nameOf);
    expect(sent).toHaveLength(1);
    await w.setEvery(ID, 3); // ainda não chegou o dia: tira o aviso
    expect(w.info(ID)).toMatchObject({ due: false, nextDay: '2026-12-17' });
    await expect(w.setEvery(ID, 0)).rejects.toThrow();
    await expect(w.setEvery(ID, 8)).rejects.toThrow();
  });

  it('arquivo da versão que contava limpezas: passa a 2 dias a partir da última troca', async () => {
    const { w } = await svc('2026-12-14T22:00:00Z', {
      [ID]: { count: 4, every: 4, since: null, dueSince: '2026-12-14T20:00:00Z', lastReset: '2026-12-14T21:17:16.979Z', notifiedDay: '2026-12-14', endedAt: null, base: 84, v: 2 },
    });
    expect(w.info(ID)).toMatchObject({ every: 2, due: false, count: 0, lastReset: '2026-12-14T21:17:16.979Z', nextDay: '2026-12-16' });
  });

  it('robô novo começa a contar de quando aparece e sobrevive a reinício', async () => {
    const { w, dir } = await svc('2026-12-14T15:00:00Z');
    await w.observe({ entityId: ID, vacuum: { phase: 'docked' } as never });
    expect(w.info(ID)).toMatchObject({ count: 0, nextDay: '2026-12-16' });
    await new Promise((r) => setTimeout(r, 20));
    const again = new VacuumWater(dir, 'America/Sao_Paulo', () => new Date('2026-12-15T15:00:00Z'));
    await again.init();
    expect(again.info(ID)).toMatchObject({ count: 1, nextDay: '2026-12-16' });
  });

  it('rotas: aparece no aparelho, troca o número e zera', async () => {
    ctx = await makeApp();
    const now = new Date().toISOString();
    ctx.ha.states.set(ID, { entity_id: ID, state: 'docked', attributes: { friendly_name: 'Robô' }, last_changed: now });
    const dev = await ctx.inject('GET', `/api/devices/${ID}`);
    expect(dev.json.vacuum.water).toMatchObject({ count: 0, every: 2, due: false });
    const set = await ctx.inject('PUT', `/api/devices/${ID}/vacuum/water`, { every: 3 });
    expect(set.json.vacuum.water).toMatchObject({ every: 3 });
    expect((await ctx.inject('PUT', `/api/devices/${ID}/vacuum/water`, { every: 8 })).status).toBe(400);
    const reset = await ctx.inject('POST', `/api/devices/${ID}/vacuum/water/reset`);
    expect(reset.json.vacuum.water).toMatchObject({ count: 0, due: false });
    expect(reset.json.vacuum.water.nextDay).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((await ctx.inject('POST', '/api/devices/light.sala/vacuum/water/reset')).status).toBeGreaterThanOrEqual(400);
  });
});
