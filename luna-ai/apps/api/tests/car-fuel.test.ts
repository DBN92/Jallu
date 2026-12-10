import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CarService } from '../src/modules/car/car.service';
import { cleanRead, fuelStats, type CarFuelRecord } from '../src/modules/car/car.fuel';
import { readPump } from '../src/modules/car/car.reader';
import { makeApp, type TestCtx } from './helpers';

const dirs: string[] = [];
let ctx: TestCtx | undefined;
afterEach(async () => {
  await ctx?.app.close();
  ctx = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
let n = 0;
const f = (date: string, km: number | null, liters: number, total: number, o: Partial<CarFuelRecord> = {}): CarFuelRecord => ({
  id: String(++n).padStart(12, 'a'),
  date,
  km,
  liters,
  total,
  price: Math.round((total / liters) * 1000) / 1000,
  fuel: 'gasolina',
  full: true,
  place: null,
  photo: false,
  ...o,
});

describe('Abastecimento: consumo', () => {
  it('tanque cheio a tanque cheio, somando os parciais do meio', () => {
    const fills = [f('2026-11-01', 30000, 40, 250), f('2026-11-08', 30200, 15, 94, { full: false }), f('2026-11-15', 30480, 25, 157), f('2026-12-02', 30960, 40, 252)];
    const s = fuelStats(fills, '2026-12-05');
    // 480 km com 15 + 25 = 40 L → 12 km/l; depois 480 km / 40 L → 12
    expect(s.fills.map((x) => x.kmL)).toEqual([12, 12, null, null]);
    expect(s.avgKmL).toBe(12);
    expect(s.monthCost).toBe(252);
    // custo por km: (94 + 157 + 252) / 960
    expect(s.costPerKm).toBe(0.52);
    // etanol compensa até 70% da última gasolina
    expect(s.ethanolRatio).toBe(0.7);
    expect(s.ethanolMax).toBe(4.41);
  });
  it('ignora consumo absurdo (km digitado errado) e trecho sem km', () => {
    const s = fuelStats([f('2026-11-01', 30000, 40, 250), f('2026-11-10', 39000, 40, 250), f('2026-11-20', null, 40, 250), f('2026-11-30', 39500, 40, 250)], '2026-12-05');
    expect(s.avgKmL).toBe(null);
  });
  it('etanol compensa pelo consumo real do carro com cada combustível', () => {
    // cada trecho queima o que entrou no começo dele: dois trechos de gasolina (480 e 460 km com 40 L)
    // e dois de etanol (340 km com 40 L cada)
    const s = fuelStats(
      [f('2026-10-01', 10000, 40, 250), f('2026-10-10', 10480, 40, 250), f('2026-10-20', 10940, 40, 170, { fuel: 'etanol' }), f('2026-10-30', 11280, 40, 170, { fuel: 'etanol' }), f('2026-11-05', 11620, 40, 252)],
      '2026-12-05',
    );
    // gasolina 940/80 = 11,75 km/l; etanol 680/80 = 8,5 → 8,5/11,75 = 0,72
    expect(s.ethanolRatio).toBe(0.72);
    expect(s.ethanolMax).toBe(4.56); // 6,30 × 0,7234
  });
});

describe('Abastecimento: leitura da foto', () => {
  it('confere os números e completa o que falta', () => {
    expect(cleanRead({ total: '248,00', litros: '39,428', preco_litro: 'R$ 6,29', combustivel: 'Gasolina Comum' })).toEqual({ liters: 39.428, total: 248, price: 6.29, fuel: 'gasolina' });
    // preço lido errado: fica com litros e total
    expect(cleanRead({ total: 248, litros: 39.428, preco_litro: 9.9 })).toMatchObject({ price: 6.29 });
    // só dois: o terceiro sai da conta
    expect(cleanRead({ total: 200, preco_litro: 4.5, combustivel: 'ÁLCOOL' })).toEqual({ liters: 44.444, total: 200, price: 4.5, fuel: 'etanol' });
    expect(cleanRead({ total: null, litros: 'ilegível' })).toEqual({ liters: null, total: null, price: null, fuel: null });
  });
  it('manda a foto para o modelo de visão e entende a resposta', async () => {
    let sent: { model: string; messages: { content: { type: string; image_url?: { url: string } }[] }[] } | null = null;
    const fetch = (async (_url: string, init: RequestInit) => {
      sent = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"total": 248.0, "litros": 39.428, "preco_litro": 6.29, "combustivel": "gasolina"}' } }] }), { status: 200 });
    }) as typeof globalThis.fetch;
    const r = await readPump(Buffer.from([0xff, 0xd8, 0xff, 1, 2]), { baseUrl: 'https://groq.test', apiKey: 'k', model: 'vision', fetch });
    expect(r).toEqual({ liters: 39.428, total: 248, price: 6.29, fuel: 'gasolina' });
    expect(sent!.model).toBe('vision');
    expect(sent!.messages[0]!.content[1]!.image_url!.url).toMatch(/^data:image\/jpeg;base64,/);
    await expect(readPump(Buffer.from([0xff]), { baseUrl: 'x', apiKey: '', model: 'v' })).rejects.toThrow(/GROQ_API_KEY/);
  });
});

describe('Abastecimento: serviço e rotas', () => {
  it('registra, atualiza o km do carro, recusa km para trás e apaga', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fuel-'));
    dirs.push(dir);
    const car = new CarService(dir, 'America/Sao_Paulo', () => new Date('2026-12-05T15:00:00Z'));
    car.setCar({ model: 'Peugeot 2008', year: 2021, nickname: null, color: null, plateEnd: null, uf: null, insurer: null, km: 32000 });
    car.addFuel({ date: '2026-11-20', km: 32400, liters: 40, total: 252, fuel: 'gasolina', full: true, place: 'Shell' });
    const r = car.addFuel({ date: '2026-12-04', km: 32880, liters: null, total: 248, price: 6.2, fuel: 'gasolina', full: true, place: null });
    expect(r.record.liters).toBe(40);
    expect(r.status.car!.km).toBe(32880);
    expect(r.status.fuel.avgKmL).toBe(12);
    expect(() => car.addFuel({ date: '2026-12-05', km: 32000, liters: 10, total: 62, fuel: 'gasolina', full: false, place: null })).toThrow(/menor/);
    expect(() => car.addFuel({ date: '2026-12-05', km: null, liters: 10, total: null, fuel: 'gasolina', full: false, place: null })).toThrow(/dois/);
    expect(car.removeFuel(r.record.id).fuel.fills).toHaveLength(1);
  });
  it('rotas com login; leitura sem chave da Groq avisa', async () => {
    ctx = await makeApp();
    await ctx.inject('PUT', '/api/car', { model: 'Peugeot 2008', km: 12000 });
    let r = await ctx.inject('POST', '/api/car/fuel', { date: '2026-12-01', km: 12300, liters: 40.5, total: 255.15, fuel: 'etanol', full: true, place: 'Shell' });
    expect(r.status).toBe(200);
    expect(r.json.created).toMatch(/^[a-f0-9]{12}$/);
    expect(r.json.fuel.fills[0]).toMatchObject({ liters: 40.5, price: 6.3, fuel: 'etanol' });
    expect(r.json.car.km).toBe(12300);
    expect((await ctx.inject('POST', '/api/car/fuel', { date: '2026-12-01', liters: 40, fuel: 'xxx', full: true })).status).toBe(400);

    const b = '----bomba';
    const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 1)]);
    const payload = Buffer.concat([Buffer.from(`--${b}\r\ncontent-disposition: form-data; name="photo"; filename="b.jpg"\r\ncontent-type: image/jpeg\r\n\r\n`), jpg, Buffer.from(`\r\n--${b}--\r\n`)]);
    const headers = { cookie: ctx.cookies, 'x-csrf-token': ctx.csrf, 'content-type': `multipart/form-data; boundary=${b}` };
    const read = await ctx.app.inject({ method: 'POST', url: '/api/car/fuel/read', payload, headers });
    expect(read.statusCode).toBe(503);
    expect(read.body).toMatch(/GROQ_API_KEY/);
    const up = await ctx.app.inject({ method: 'POST', url: `/api/car/fuel/${r.json.created}/photo`, payload, headers });
    expect(up.json().fuel.fills[0].photo).toBe(true);
    expect((await ctx.app.inject({ method: 'GET', url: `/api/car/fuel/${r.json.created}/photo`, headers: { cookie: ctx.cookies } })).headers['content-type']).toBe('image/jpeg');
    expect((await ctx.app.inject({ method: 'GET', url: '/api/car' })).statusCode).toBe(401);
    r = await ctx.inject('DELETE', `/api/car/fuel/${r.json.created}`);
    expect(r.json.fuel.fills).toHaveLength(0);
  });
});
