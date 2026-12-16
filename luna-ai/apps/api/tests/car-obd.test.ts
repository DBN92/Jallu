import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OBD_SAFE, parseObd } from '../src/modules/car/car.obd';
import { CarService } from '../src/modules/car/car.service';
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
    car.notify = (title) => sent.push(title);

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
