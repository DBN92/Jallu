import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OBD_SAFE, parseObd } from '../src/modules/car/car.obd';
import { CarService } from '../src/modules/car/car.service';
import { estimateTank } from '../src/modules/car/car.obdfuel';
import { makeApp, type TestCtx } from './helpers';

const dirs: string[] = [];
let ctx: TestCtx | undefined;
afterEach(async () => {
  await ctx?.app.close();
  ctx = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const a = (cmd: string, out: string) => ({ cmd, out });
const INIT = [a('ATZ', 'ELM327 v1.5\r\r>'), a('ATE0', 'OK\r>'), a('ATI', 'ELM327 v1.5\r>')];
/** Carro desligado: só a bateria */
const off = (v: string) => [...INIT, a('ATRV', `${v}V\r>`), a('0100', 'SEARCHING...\rUNABLE TO CONNECT\r\r>')];
/** Carro ligado (CAN 11 bit), luz acesa com P0301 */
const on = (codes = '43 01 03 01 \r>', milByte = '81', v2 = '14.1') => [
  ...INIT,
  a('ATRV', '12.3V\r>'),
  a('0100', 'SEARCHING...\r41 00 BE 3E B8 13 \r\r>'),
  a('ATDPN', 'A6\r>'),
  a('0101', `41 01 ${milByte} 07 E5 00 \r>`),
  a('03', codes),
  a('07', '47 00 \r>'),
  a('0A', 'NO DATA\r>'),
  a('0105', '41 05 81 \r>'),
  a('0131', '41 31 30 C0 \r>'),
  a('0121', 'NO DATA\r>'),
  a('01A6', 'NO DATA\r>'),
  a('ATRV', `${v2}V\r>`),
];

describe('Ponte do carro (OBD2 pelo tablet)', () => {
  it('só aceita pedidos de leitura', () => {
    for (const ok of ['ATZ', 'ATRV', '0100', '03', '07', '0A', '01A6']) expect(OBD_SAFE.test(ok)).toBe(true);
    for (const bad of ['04', '14FF00', '2E', 'ATMA', '0100\r04']) expect(OBD_SAFE.test(bad)).toBe(false);
  });

  it('carro desligado: só a bateria', () => {
    const r = parseObd(off('12.5'), { name: 'OBDII', rssi: -70 });
    expect(r).toMatchObject({ ecu: false, battery: 12.5, running: false, adapter: 'ELM327 v1.5', name: 'OBDII', rssi: -70, mil: null, stored: [] });
  });

  it('carro ligado: luz, códigos, motor, km e alternador', () => {
    const r = parseObd(on());
    expect(r).toMatchObject({ ecu: true, protocol: 'CAN 11 bit 500 kbps', mil: { on: true, count: 1 }, stored: ['P0301'], pending: [], coolant: 89, sinceClear: 12480, odometer: null, battery: 12.3, batteryEnd: 14.1, running: true });
  });

  it('ignora respostas de pedidos fora da lista', () => {
    const r = parseObd([...off('12.5'), { cmd: '04', out: '44\r>' }]);
    expect(r.battery).toBe(12.5);
  });

  it('avisa luz de defeito e código novo uma vez; bateria fraca só com duas leituras seguidas', () => {
    const dir = mkdtempSync(join(tmpdir(), 'car-obd-'));
    dirs.push(dir);
    let now = new Date('2026-12-16T22:00:00Z');
    const car = new CarService(dir, 'America/Sao_Paulo', () => now);
    car.setCar({ model: 'Peugeot 2008', year: null, nickname: null, color: null, plateEnd: null, uf: null, insurer: null, km: 12000 });
    const sent: string[] = [];
    car.notify = (title, _b, tag) => tag !== 'carro-leitura' && sent.push(title); // o aviso de leitura tem teste próprio

    car.obdReport(parseObd(on('43 00 \r>', '00')));
    expect(sent).toEqual([]); // sem luz e sem código
    car.obdReport(parseObd(on()));
    car.obdReport(parseObd(on()));
    expect(sent).toEqual(['Luz de defeito acesa no carro']);
    car.obdReport(parseObd(on('43 02 03 01 01 71 \r>')));
    expect(sent).toHaveLength(2);

    car.obdReport(parseObd(off('11.8')));
    expect(sent).toHaveLength(2); // uma leitura baixa só
    car.obdReport(parseObd(off('11.7')));
    expect(sent.at(-1)).toBe('Bateria do carro fraca');
    car.obdReport(parseObd(off('11.6')));
    expect(sent).toHaveLength(3); // não repete no mesmo dia
    now = new Date('2026-12-20T22:00:00Z');
    car.obdReport(parseObd(off('11.6')));
    expect(sent).toHaveLength(4);

    const st = car.status().obd!;
    expect(st.low).toBe(true);
    expect(st.last).toMatchObject({ ecu: false, battery: 11.6 });
    expect(st.lastFull).toMatchObject({ stored: ['P0301', 'P0171'] });
  });

  it('hodômetro informado pelo carro atualiza o km', () => {
    const dir = mkdtempSync(join(tmpdir(), 'car-obd-'));
    dirs.push(dir);
    const car = new CarService(dir, 'America/Sao_Paulo', () => new Date('2026-12-16T22:00:00Z'));
    car.setCar({ model: 'Peugeot 2008', year: null, nickname: null, color: null, plateEnd: null, uf: null, insurer: null, km: 12000 });
    const ans = on('43 00 \r>', '00').map((x) => (x.cmd === '01A6' ? a('01A6', '41 A6 00 01 E2 40 \r>') : x));
    car.obdReport(parseObd(ans));
    expect(car.status().car!.km).toBe(12346);
  });

  it('rota: aceita o token do tablet, recusa pedido proibido e sem login', async () => {
    ctx = await makeApp();
    await ctx.inject('PUT', '/api/car', { model: 'Peugeot 2008', km: 12000 });
    const token = (await ctx.inject('POST', '/api/siri/tokens', { name: 'Tablet da sala' })).json.token as string;
    const post = (body: unknown, auth?: string) => ctx!.app.inject({ method: 'POST', url: '/api/car/obd', payload: body as object, headers: auth ? { authorization: `Bearer ${auth}` } : {} });
    const res = await post({ answers: off('12.6'), name: 'OBDII', rssi: -72 }, token);
    expect(res.statusCode).toBe(200);
    expect(res.json().obd.last).toMatchObject({ battery: 12.6, ecu: false });
    expect((await post({ answers: [{ cmd: '04', out: '' }] }, token)).statusCode).toBe(400);
    expect((await post({ answers: off('12.6') })).statusCode).toBe(401);
    const st = await ctx.inject('GET', '/api/car');
    expect(st.json.obd.last.battery).toBe(12.6);
  });
});

describe('Ponte do carro: combustível', () => {
  /** Carro ligado com nível do tanque (hex) e km desde que apagaram os códigos */
  const fuelOn = (fuelHex: string | null, km: number) => [
    ...INIT,
    a('ATRV', '14.0V\r>'),
    a('0100', '41 00 BE 3E B8 13 \r>'),
    a('ATDPN', 'A6\r>'),
    a('0101', '41 01 00 07 E5 00 \r>'),
    a('0120', fuelHex ? '41 20 80 02 00 01 \r>' : '41 20 80 00 00 01 \r>'),
    a('012F', fuelHex ? `41 2F ${fuelHex} \r>` : 'NO DATA\r>'),
    a('0131', `41 31 ${(km >> 8).toString(16).padStart(2, '0')} ${(km & 255).toString(16).padStart(2, '0')} \r>`),
  ];
  const pct = (p: number) => Math.round((p * 255) / 100).toString(16).padStart(2, '0');

  it('lê o nível do tanque e o que o carro informa', () => {
    const r = parseObd(fuelOn('9E', 1000));
    expect(r).toMatchObject({ fuel: 62, fuelSupported: true, sinceClear: 1000 });
    expect(r.pids).toContain('2F');
    expect(r.pids).toContain('05');
    expect(parseObd(fuelOn(null, 1000))).toMatchObject({ fuel: null, fuelSupported: false });
    expect(parseObd(off('12.4'))).toMatchObject({ fuel: null, fuelSupported: null, pids: null });
  });

  it('viagem, média, autonomia e gasto do mês pelo nível do tanque', () => {
    const dir = mkdtempSync(join(tmpdir(), 'car-fuel-'));
    dirs.push(dir);
    let now = new Date('2026-12-16T12:00:00Z');
    const car = new CarService(dir, 'America/Sao_Paulo', () => now);
    car.setCar({ model: 'Peugeot 2008', year: null, nickname: null, color: null, plateEnd: null, uf: null, insurer: null, tankL: 50, km: 12000 });
    car.addFuel({ date: '2026-12-10', km: 11900, liters: 40, total: 240, fuel: 'gasolina', full: true, place: null });
    const read = (p: number, km: number, min: number) => {
      now = new Date(now.getTime() + min * 60_000);
      return car.obdReport(parseObd(fuelOn(pct(p), km), {}, now))!.fuel;
    };
    read(80, 1000, 0); // chegou
    read(80, 1000, 600); // saiu no dia seguinte (mesmo km: não vira viagem)
    let f = read(76, 1023, 45); // voltou: 23 km, 4 % de 50 L = 2 L
    expect(f.lastTrip).toMatchObject({ km: 23, liters: 2 });
    expect(f.lastTrip!.cost).toBeCloseTo(12, 0); // R$ 6/L (o medidor anda de 0,4 em 0,4 %)
    expect(f.now).toMatchObject({ pct: 76.1, liters: 38.1 });
    expect(f.avg.kmL).toBeNull(); // menos de 100 km
    read(70, 1083, 300);
    f = read(64, 1143, 300); // 143 km com 16 % (8 L) ≈ 17,9 km/L
    expect(f.avg.km).toBe(143);
    expect(f.avg.kmL).toBeCloseTo(17.9, 0);
    expect(f.now!.rangeKm).toBeGreaterThan(500);
    expect(f.month).toMatchObject({ via: 'ponte', km: 143 });
    // abasteceu no meio: o trecho não conta como gasto negativo
    f = read(95, 1150, 300);
    expect(f.lastTrip).toMatchObject({ km: 7, liters: null });
    expect(f.avg.km).toBe(143);
  });

  it('carro que não informa o tanque: diz que não informa', () => {
    const dir = mkdtempSync(join(tmpdir(), 'car-fuel-'));
    dirs.push(dir);
    const car = new CarService(dir, 'America/Sao_Paulo', () => new Date('2026-12-16T12:00:00Z'));
    car.setCar({ model: 'Peugeot 2008', year: null, nickname: null, color: null, plateEnd: null, uf: null, insurer: null, km: 12000 });
    const f = car.obdReport(parseObd(fuelOn(null, 1000)))!.fuel;
    expect(f).toMatchObject({ supported: false, now: null, lastTrip: null });
  });

  it('carro sem a faixa 21–40 (não responde 0120): não informa o tanque', () => {
    const ans = fuelOn(null, 1000).map((x) =>
      x.cmd === '0100' ? a('0100', '41 00 BE 3E B8 12 \r>') : x.cmd === '0120' ? a('0120', 'NO DATA\r>') : x,
    );
    expect(parseObd(ans)).toMatchObject({ fuel: null, fuelSupported: false });
  });

  it('informa o tanque mas não a distância: mostra o nível mesmo assim', () => {
    const dir = mkdtempSync(join(tmpdir(), 'car-fuel-'));
    dirs.push(dir);
    const car = new CarService(dir, 'America/Sao_Paulo', () => new Date('2026-12-16T12:00:00Z'));
    car.setCar({ model: 'Peugeot 2008', year: null, nickname: null, color: null, plateEnd: null, uf: null, insurer: null, km: 12000 });
    const ans = fuelOn(pct(40), 1000).map((x) => (x.cmd === '0131' ? a('0131', 'NO DATA\r>') : x));
    const f = car.obdReport(parseObd(ans))!.fuel;
    expect(f?.supported).toBe(true);
    expect(f?.now?.pct).toBeCloseTo(40, 0);
    expect(f?.lastTrip).toBeNull();
  });

  it('tanque calculado: tanque cheio, abastecimento no meio e km rodados', () => {
    const fills = [
      { date: '2026-12-01', km: 9500, liters: 38, full: true },
      { date: '2026-12-12', km: 10000, liters: 40, full: true },
      { date: '2026-12-14', km: 10200, liters: 10, full: false },
    ];
    // 50 L cheio; 200 km a 12,5 = 16 L → 34 + 10 = 44; mais 150 km = 12 L → 32 L (64 %)
    expect(estimateTank(fills, 10350, 50, 12.5)).toEqual({ pct: 64, liters: 32, from: '2026-12-12', km: 350 });
    expect(estimateTank(fills.map((f) => ({ ...f, full: false })), 10350, 50, 12.5)).toBeNull();
    expect(estimateTank(fills, 10350, 50, null)).toBeNull();
    expect(estimateTank(fills, 10350, null, 12.5)).toBeNull();
    // rodou mais que o tanque: não fica negativo
    expect(estimateTank(fills, 12000, 50, 12.5)?.pct).toBe(0);
  });

  it('carro sem tanque no OBD: km anda sozinho pela ponte e o cartão mostra o calculado', () => {
    const dir = mkdtempSync(join(tmpdir(), 'car-fuel-'));
    dirs.push(dir);
    const car = new CarService(dir, 'America/Sao_Paulo', () => new Date('2026-12-16T12:00:00Z'));
    car.setCar({ model: 'Peugeot 2008', year: null, nickname: null, color: null, plateEnd: null, uf: null, insurer: null, tankL: 50, km: 12000 });
    car.addFuel({ date: '2026-12-01', km: 12000, liters: 45, total: 270, price: 6, fuel: 'gasolina', full: true, place: null });
    car.addFuel({ date: '2026-12-12', km: 12500, liters: 40, total: 240, price: 6, fuel: 'gasolina', full: true, place: null });
    car.obdReport(parseObd(fuelOn(null, 8287)));
    const f = car.obdReport(parseObd(fuelOn(null, 8337)))!.fuel!;
    expect(car.status().car!.km).toBe(12550);
    expect(f.supported).toBe(false);
    expect(f.now).toMatchObject({ pct: 92, liters: 46, calc: { from: '2026-12-12', km: 50 } });
    expect(f.now!.rangeKm).toBe(575);
    // acertou o km pelo painel: a próxima leitura só recomeça a conta (não soma de novo o que já andou)
    car.obdReport(parseObd(fuelOn(null, 8337)));
    car.setKm(12600);
    car.obdReport(parseObd(fuelOn(null, 8360)));
    expect(car.status().car!.km).toBe(12600);
    car.obdReport(parseObd(fuelOn(null, 8370)));
    expect(car.status().car!.km).toBe(12610);
    // apagaram os códigos (contador voltou): não mexe no km
    car.obdReport(parseObd(fuelOn(null, 3)));
    expect(car.status().car!.km).toBe(12610);
  });

  it('avisa no celular “Leitura feita e atualizada” só quando o carro respondeu, no máximo a cada 30 min', () => {
    const dir = mkdtempSync(join(tmpdir(), 'car-fuel-'));
    dirs.push(dir);
    let now = new Date('2026-12-16T12:00:00Z');
    const car = new CarService(dir, 'America/Sao_Paulo', () => now);
    car.setCar({ model: 'Peugeot 2008', year: null, nickname: null, color: null, plateEnd: null, uf: null, insurer: null, tankL: 50, km: 12000 });
    const sent: { title: string; body: string; tag: string }[] = [];
    car.notify = (title, body, tag) => sent.push({ title, body, tag });
    car.obdReport(parseObd(off('12.5')));
    expect(sent.filter((x) => x.tag === 'carro-leitura')).toHaveLength(0);
    car.obdReport(parseObd(fuelOn(null, 8287)));
    car.obdReport(parseObd(fuelOn(null, 8290)));
    now = new Date('2026-12-16T12:20:00Z');
    car.obdReport(parseObd(fuelOn(null, 8300)));
    let reads = sent.filter((x) => x.tag === 'carro-leitura');
    expect(reads).toHaveLength(1);
    expect(reads[0]!.title).toBe('Leitura feita e atualizada');
    expect(reads[0]!.body).toMatch(/12\.000 km · bateria 14,0 V · sem códigos de defeito/);
    now = new Date('2026-12-16T12:45:00Z');
    car.obdReport(parseObd(fuelOn(null, 8320)));
    reads = sent.filter((x) => x.tag === 'carro-leitura');
    expect(reads).toHaveLength(2);
    expect(reads[1]!.body).toMatch(/^12\.033 km/);
  });

  it('pergunta o km na chegada, sem repetir antes de 3 dias nem de madrugada', () => {
    const dir = mkdtempSync(join(tmpdir(), 'car-km-'));
    dirs.push(dir);
    let now = new Date('2026-12-16T15:00:00Z');
    const car = new CarService(dir, 'America/Sao_Paulo', () => now);
    car.setCar({ model: 'Peugeot 2008', year: null, nickname: null, color: null, plateEnd: null, uf: null, insurer: null, tankL: 50, km: 12000 });
    const asks: string[] = [];
    car.notify = (title, _b, tag) => tag === 'carro-km' && asks.push(title);
    const read = (iso: string) => {
      now = new Date(iso);
      car.obdReport(parseObd(off('12.5'), {}, now));
    };
    read('2026-12-16T15:05:00Z');
    read('2026-12-16T18:00:00Z'); // chegou, mas o km é de hoje
    expect(asks).toHaveLength(0);
    read('2026-12-20T03:00:00Z'); // chegou à meia-noite: não incomoda
    expect(asks).toHaveLength(0);
    read('2026-12-20T15:00:00Z'); // chegou de dia
    expect(asks).toEqual(['Quantos km está marcando?']);
    read('2026-12-20T15:05:00Z'); // parado em casa
    read('2026-12-20T20:00:00Z'); // outra chegada no mesmo dia
    read('2026-12-22T20:00:00Z');
    expect(asks).toHaveLength(1);
    read('2026-12-23T20:00:00Z'); // 3 dias depois, ainda sem km
    expect(asks).toHaveLength(2);
    car.setKm(12300);
    read('2026-12-25T20:00:00Z');
    expect(asks).toHaveLength(2);
    // carro que informa a distância pelo OBD2 não precisa perguntar
    now = new Date('2026-12-30T20:00:00Z');
    car.obdReport(parseObd(fuelOn(null, 8287), {}, now));
    expect(asks).toHaveLength(2);
  });

  it('km informado no dia entra no abastecimento que ficou sem km', () => {
    const dir = mkdtempSync(join(tmpdir(), 'car-km-'));
    dirs.push(dir);
    let now = new Date('2026-12-16T15:00:00Z');
    const car = new CarService(dir, 'America/Sao_Paulo', () => now);
    car.setCar({ model: 'Peugeot 2008', year: null, nickname: null, color: null, plateEnd: null, uf: null, insurer: null, tankL: 50, km: 12000 });
    const asks: string[] = [];
    car.notify = (title, _b, tag) => tag === 'carro-km' && asks.push(title);
    const fill = { date: '2026-12-16', km: null, liters: 40, total: 160, fuel: 'etanol' as const, full: true, place: null };
    const a1 = car.addFuel(fill).record;
    car.askKmAfterFuel(a1);
    expect(asks).toEqual(['Qual é o km do painel?']);
    car.setKm(12100);
    expect(car.status().fuel.fills.find((f) => f.id === a1.id)!.km).toBe(12100);
    // com km, não pergunta; abastecimento de outro dia não é alterado
    car.askKmAfterFuel(car.addFuel({ ...fill, km: 12200 }).record);
    expect(asks).toHaveLength(1);
    const a3 = car.addFuel(fill).record;
    now = new Date('2026-12-18T15:00:00Z');
    car.setKm(12400);
    expect(car.status().fuel.fills.find((f) => f.id === a3.id)!.km).toBeNull();
  });
});
