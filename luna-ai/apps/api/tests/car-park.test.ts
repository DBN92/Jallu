import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CarService, distanceM } from '../src/modules/car/car.service';
import { compareFuel } from '../src/modules/car/car.fuel';
import { makeApp, type TestCtx } from './helpers';

const dirs: string[] = [];
let ctx: TestCtx | undefined;
afterEach(async () => {
  await ctx?.app.close();
  ctx = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const HOME = { lat: -23.55052, lon: -46.633308 };

describe('Etanol ou gasolina', () => {
  it('pelo consumo real do carro', () => {
    const st = { gasKmL: 11.6, ethKmL: 8.4, ethanolRatio: 0.72, tankL: 41 };
    const a = compareFuel(st, 6.29, 4.19);
    expect(a).toMatchObject({ winner: 'etanol', real: true, ethanolMax: 4.53, gasPerKm: 0.54, ethPerKm: 0.5 });
    expect(a.saving).toBeGreaterThan(10);
    expect(compareFuel(st, 6.29, 4.79).winner).toBe('gasolina');
    expect(compareFuel(st, 6.29, 4.5).winner).toBe('empate');
  });
  it('sem tanques: regra dos 70% e sem custo por km', () => {
    const c = compareFuel({ gasKmL: null, ethKmL: null, ethanolRatio: 0.7, tankL: null }, 6, 4);
    expect(c).toMatchObject({ winner: 'etanol', real: false, ethanolMax: 4.2, gasPerKm: null, saving: null });
  });
});

describe('Onde estacionei', () => {
  const svc = () => {
    const dir = mkdtempSync(join(tmpdir(), 'car-park-'));
    dirs.push(dir);
    const s = new CarService(dir, 'America/Sao_Paulo', () => new Date('2026-12-13T15:00:00Z'));
    s.setCar({ model: 'Peugeot 2008', year: 2021, nickname: null, color: null, plateEnd: null, uf: null, insurer: null, km: 30000 });
    const sent: string[] = [];
    s.notifyUser = (uid, title) => sent.push(`${uid}:${title}`);
    return { s, sent };
  };
  it('distância e “em casa”', () => {
    expect(distanceM(HOME, { lat: HOME.lat + 0.01, lon: HOME.lon })).toBeGreaterThan(1100);
    const { s } = svc();
    let p = s.park({ lat: HOME.lat + 0.0005, lon: HOME.lon, acc: 20, via: 'app', userId: 'u' }, HOME).parked!;
    expect(p).toMatchObject({ home: true, via: 'app' });
    p = s.park({ lat: HOME.lat + 0.02, lon: HOME.lon, acc: 20, via: 'app', userId: 'u' }, HOME).parked!;
    expect(p.home).toBe(false);
    expect(p.distM).toBeGreaterThan(2000);
    p = s.park({ lat: HOME.lat, lon: HOME.lon, acc: null, via: 'app', userId: 'u' }, null).parked!;
    expect(p).toMatchObject({ distM: null, home: false });
    expect(() => s.park({ lat: 0, lon: 0, acc: null, via: 'app', userId: 'u' }, HOME)).toThrow();
  });
  it('banco de trás: só pelo Atalho, só quando ligado (auto = depois do nascimento)', () => {
    const { s, sent } = svc();
    s.park({ lat: HOME.lat, lon: HOME.lon, acc: 10, via: 'atalho', userId: 'u1' }, HOME);
    expect(sent).toEqual([]);
    expect(s.status().backSeat).toEqual({ mode: 'auto', active: false });
    s.babyBorn = () => true;
    expect(s.status().backSeat.active).toBe(true);
    s.park({ lat: HOME.lat, lon: HOME.lon, acc: 10, via: 'app', userId: 'u1' }, HOME);
    expect(sent).toEqual([]);
    s.park({ lat: HOME.lat, lon: HOME.lon, acc: 10, via: 'atalho', userId: 'u1' }, HOME);
    expect(sent).toEqual(['u1:Conferiu o banco de trás?']);
    s.setBackSeat('off');
    s.park({ lat: HOME.lat, lon: HOME.lon, acc: 10, via: 'atalho', userId: 'u1' }, HOME);
    expect(sent.length).toBe(1);
  });
  it('rotas: app com login e Atalho com a chave', async () => {
    ctx = await makeApp();
    await ctx.inject('PUT', '/api/car', { model: 'Peugeot 2008', km: 12000 });
    await ctx.inject('PUT', '/api/location/home', { name: 'Casa', latitude: HOME.lat, longitude: HOME.lon });
    let r = await ctx.inject('POST', '/api/car/parked', { lat: HOME.lat + 0.02, lon: HOME.lon, acc: 15 });
    expect(r.status).toBe(200);
    expect(r.json.parked).toMatchObject({ via: 'app', home: false });
    expect((await ctx.inject('PUT', '/api/car/backseat', { mode: 'on' })).json.backSeat).toEqual({ mode: 'on', active: true });
    const token = (await ctx.inject('POST', '/api/siri/tokens', { name: 'Carro' })).json.token as string;
    // Atalho manda latitude/longitude como texto com vírgula
    const res = await ctx.app.inject({ method: 'POST', url: '/api/car/parked/atalho', headers: { authorization: `Bearer ${token}` }, payload: { lat: String(HOME.lat).replace('.', ','), lon: String(HOME.lon) } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('Carro em casa.');
    expect((await ctx.inject('GET', '/api/car')).json.parked).toMatchObject({ via: 'atalho', home: true });
    const bad = await ctx.app.inject({ method: 'POST', url: '/api/car/parked/atalho', headers: { authorization: 'Bearer luna_xxxxxxxxxxxxxxxxxxxxxxxxxxxx' }, payload: { lat: 1, lon: 1 } });
    expect(bad.statusCode).toBe(401);
    const noLogin = await ctx.app.inject({ method: 'POST', url: '/api/car/parked', payload: { lat: 1, lon: 1 } });
    expect(noLogin.statusCode).toBe(401);
  });
});
