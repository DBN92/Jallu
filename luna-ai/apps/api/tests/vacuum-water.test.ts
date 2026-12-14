import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { VacuumInfo } from '@luna/shared';
import { VacuumWater } from '../src/modules/devices/vacuum-water';
import { makeApp, type TestCtx } from './helpers';

const dirs: string[] = [];
let ctx: TestCtx | undefined;
afterEach(async () => {
  await ctx?.app.close();
  ctx = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const robo = (phase: VacuumInfo['phase']) => ({ entityId: 'vacuum.robo', name: 'Robô', vacuum: { phase } as VacuumInfo });

async function svc(start = '2026-12-14T12:00:00Z') {
  const dir = mkdtempSync(join(tmpdir(), 'vac-water-'));
  dirs.push(dir);
  let now = new Date(start);
  const w = new VacuumWater(dir, 'America/Sao_Paulo', () => now);
  await w.init();
  const sent: string[] = [];
  w.notify = (title) => sent.push(title);
  const run = async (min: number) => {
    await w.observe(robo('cleaning'));
    now = new Date(now.getTime() + min * 60_000);
    await w.observe(robo('returning'));
    await w.observe(robo('docked'));
  };
  return { w, sent, run, dir, set: (iso: string) => (now = new Date(iso)), advance: (min: number) => (now = new Date(now.getTime() + min * 60_000)) };
}

describe('Água do robô', () => {
  it('conta limpezas completas e avisa na 4ª', async () => {
    const { w, sent, run, dir } = await svc();
    await w.observe(robo('docked'));
    await run(25);
    await run(1); // muito curta: não conta
    await run(30);
    await run(40);
    expect(w.info('vacuum.robo')).toMatchObject({ count: 3, every: 4, due: false });
    expect(sent).toEqual([]);
    await run(20);
    expect(w.info('vacuum.robo')).toMatchObject({ count: 4, due: true });
    expect(sent).toEqual(['Hora de cuidar da água do Robô']);
    // mais limpezas não repetem o aviso nem passam de 4/4
    await run(20);
    expect(sent).toHaveLength(1);
    expect(w.info('vacuum.robo').count).toBe(4);
    expect(statSync(join(dir, 'vacuum-water.json')).mode & 0o777).toBe(0o600);
  });

  it('pausa no meio continua sendo uma limpeza só', async () => {
    const { w, advance } = await svc();
    await w.observe(robo('docked'));
    await w.observe(robo('cleaning'));
    advance(10);
    await w.observe(robo('paused'));
    advance(5);
    await w.observe(robo('cleaning'));
    advance(10);
    await w.observe(robo('docked'));
    expect(w.info('vacuum.robo').count).toBe(1);
  });

  it('lembra de novo uma vez por dia a partir das 9h, até marcar “Já troquei”', async () => {
    const { w, sent, run, set } = await svc('2026-12-14T12:00:00Z');
    for (let i = 0; i < 4; i++) await run(20);
    expect(sent).toHaveLength(1);
    await w.daily(() => 'Robô');
    expect(sent).toHaveLength(1); // já avisou hoje
    set('2026-12-15T10:00:00Z'); // 07:00 em São Paulo: cedo
    await w.daily(() => 'Robô');
    expect(sent).toHaveLength(1);
    set('2026-12-15T12:30:00Z'); // 09:30
    await w.daily(() => 'Robô');
    await w.daily(() => 'Robô');
    expect(sent).toEqual(['Hora de cuidar da água do Robô', 'A água do Robô ainda precisa de troca']);
    expect(await w.reset('vacuum.robo')).toMatchObject({ count: 0, due: false });
    set('2026-12-16T12:30:00Z');
    await w.daily(() => 'Robô');
    expect(sent).toHaveLength(2);
  });

  it('limpeza que termina com o servidor desligado conta ao voltar', async () => {
    const { w, dir, advance } = await svc();
    await w.observe(robo('docked'));
    await w.observe(robo('cleaning'));
    advance(30);
    const again = new VacuumWater(dir, 'America/Sao_Paulo', () => new Date('2026-12-14T12:30:00Z'));
    await again.init();
    await again.observe(robo('docked'));
    expect(again.info('vacuum.robo').count).toBe(1);
  });

  it('rotas: aparece no aparelho, troca o número e zera', async () => {
    ctx = await makeApp();
    const now = new Date().toISOString();
    ctx.ha.states.set('vacuum.robo', { entity_id: 'vacuum.robo', state: 'docked', attributes: { friendly_name: 'Robô' }, last_changed: now });
    const dev = await ctx.inject('GET', '/api/devices/vacuum.robo');
    expect(dev.json.vacuum.water).toMatchObject({ count: 0, every: 4, due: false });
    const set = await ctx.inject('PUT', '/api/devices/vacuum.robo/vacuum/water', { every: 3 });
    expect(set.json.vacuum.water).toMatchObject({ every: 3 });
    expect((await ctx.inject('PUT', '/api/devices/vacuum.robo/vacuum/water', { every: 1 })).status).toBe(400);
    const reset = await ctx.inject('POST', '/api/devices/vacuum.robo/vacuum/water/reset');
    expect(reset.json.vacuum.water).toMatchObject({ count: 0, due: false });
    expect(reset.json.vacuum.water.lastReset).toBeTruthy();
    expect((await ctx.inject('POST', '/api/devices/light.sala/vacuum/water/reset')).status).toBeGreaterThanOrEqual(400);
  });
});
