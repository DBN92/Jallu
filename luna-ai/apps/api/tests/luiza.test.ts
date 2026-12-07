import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { LuizaService, ageText } from '../src/modules/luiza/luiza.service';
import { curves, percentile, zScore } from '../src/modules/luiza/luiza.data';
import { roomSensors } from '../src/modules/luiza/luiza.routes';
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
  const d = mkdtempSync(join(tmpdir(), 'luiza-'));
  dirs.push(d);
  return d;
};
/** Relógio fixo: 06/12/2026 às 10h em São Paulo */
const clock = (iso = '2026-12-06T13:00:00Z') => {
  let t = Date.parse(iso);
  const f = () => new Date(t);
  f.set = (s: string) => (t = Date.parse(s));
  return f as (() => Date) & { set: (s: string) => void };
};

describe('Luiza: curvas da OMS', () => {
  it('a mediana dá percentil 50 e os extremos ficam nas pontas', () => {
    // Menina ao nascer: mediana de peso 3,2322 kg, altura 49,1477 cm, cabeça 33,8787 cm
    expect(percentile('weight', 0, 3.2322)).toBe(50);
    expect(percentile('length', 0, 49.1477)).toBe(50);
    expect(percentile('head', 0, 33.8787)).toBe(50);
    expect(percentile('weight', 61, 5.1)!).toBeGreaterThan(40);
    expect(percentile('weight', 61, 5.1)!).toBeLessThan(60);
    expect(percentile('weight', 61, 3)!).toBeLessThan(1);
    expect(zScore('weight', 5000, 10)).toBeNull();
    const c = curves('weight', 183);
    expect(c.days[0]).toBe(0);
    expect(c.days[c.days.length - 1]).toBe(183);
    expect(c.p50[0]).toBeCloseTo(3.23, 1);
    expect(c.p3[5]!).toBeLessThan(c.p50[5]!);
    expect(c.p97[5]!).toBeGreaterThan(c.p50[5]!);
  });

  it('idade em texto', () => {
    expect(ageText(5)).toBe('5 dias');
    expect(ageText(66)).toBe('2 meses e 5 dias');
    expect(ageText(61)).toBe('2 meses');
    expect(ageText(400)).toBe('1 ano e 1 mês');
  });
});

describe('Luiza: gestação e depois do nascimento', () => {
  it('conta semanas, dias e o que falta pela data prevista', () => {
    const s = new LuizaService(tmp(), 'America/Sao_Paulo', clock(), { due: '2027-01-27' });
    const st = s.status();
    expect(st.phase).toBe('gestacao');
    expect(st.gestation).toMatchObject({ weeks: 32, days: 4, daysLeft: 52 });
    expect(st.gestation!.size?.like).toBe('um abacaxi');
    // Mala e vacinas vêm prontas; dTpa (20 sem) e VSR (28 sem) já podem
    expect(st.bag.length).toBeGreaterThan(15);
    const mae = st.vaccines.filter((v) => v.who === 'mae');
    expect(mae.find((v) => v.name.startsWith('VSR'))!.level).toBe('warn');
    expect(st.vaccines.find((v) => v.who === 'bebe' && v.name === 'BCG')!.when).toBe('ao nascer');
  });

  it('nascimento: vacinas ganham data, primeiro ponto de crescimento e primeiros dias', () => {
    const now = clock('2027-01-28T13:00:00Z');
    const s = new LuizaService(tmp(), 'America/Sao_Paulo', now, { due: '2027-01-27' });
    let st = s.setBirth({ date: '2027-01-26', time: '07:40', weight: 3.2, length: 49, head: 34 });
    expect(st.phase).toBe('bebe');
    expect(st.age!.text).toBe('2 dias');
    expect(st.growth).toHaveLength(1);
    expect(st.growth[0]!.pWeight).toBeGreaterThan(40);
    const two = st.vaccines.find((v) => v.who === 'bebe' && v.note === '1ª dose' && v.name.startsWith('Penta'))!;
    expect(two.dueDate).toBe('2027-03-28');
    expect(st.firstDays.find((f) => f.key === 'pezinho')!.dueDate).toBe('2027-01-31');
    // Atrasos só depois de passar do prazo
    now.set('2027-05-20T13:00:00Z');
    st = s.status();
    expect(st.vaccines.find((v) => v.id === two.id)!.level).toBe('late');
    st = s.setVaccine(two.id, '2027-03-29');
    expect(st.vaccines.find((v) => v.id === two.id)!.level).toBe('done');
  });

  it('peso e tamanho: ultrassom na gestação e correção das medidas', () => {
    const now = clock();
    const s = new LuizaService(tmp(), 'America/Sao_Paulo', now, { due: '2027-01-27' });
    let st = s.setEstimate({ date: '2026-12-04', weight: 1.85, length: 43 });
    expect(st.gestation!.estimate).toMatchObject({ weight: 1.85, length: 43, weeks: 32, days: 2 });
    expect(() => s.setEstimate({ date: '2026-12-04', weight: null, length: null })).toThrow();
    st = s.setEstimate(null);
    expect(st.gestation!.estimate).toBeNull();
    // Depois do nascimento: corrigir a medida do nascimento também corrige os dados do nascimento
    now.set('2027-02-10T13:00:00Z');
    s.setBirth({ date: '2027-01-26', time: null, weight: 3.2, length: 49, head: 34 });
    st = s.updateGrowth('nascimento', { date: '2000-01-01', weight: 3.25, length: 49.5, head: 34 });
    expect(st.profile.birth).toMatchObject({ date: '2027-01-26', weight: 3.25, length: 49.5 });
    expect(st.growth[0]).toMatchObject({ date: '2027-01-26', weight: 3.25 });
    const g = s.addGrowth({ date: '2027-02-09', weight: 4, length: null, head: null }).item;
    st = s.updateGrowth(g.id, { date: '2027-02-09', weight: 4.1, length: 52, head: null });
    expect(st.growth.find((x) => x.id === g.id)).toMatchObject({ weight: 4.1, length: 52 });
  });

  it('mamãe e papai: quem registrou e o “dei” do remédio', () => {
    const now = clock('2027-02-10T13:00:00Z');
    const s = new LuizaService(tmp(), 'America/Sao_Paulo', now, { due: '2027-01-27' });
    s.setBirth({ date: '2027-01-26', time: null, weight: null, length: null, head: null });
    s.setRole('u1', 'papai');
    s.setRole('u2', 'mamae');
    s.addQuestion('Pode dar ovo?', 'u2');
    let st = s.saveMed({ name: 'Paracetamol', dose: '5 gotas', everyHours: 6, until: null, active: true }, 'u1');
    const med = st.meds[0]!;
    st = s.addLog({ kind: 'remedio', value: null, detail: null, medId: med.id }, 'u1').status;
    expect(st.logs[0]!.by).toBe('Papai');
    expect(st.questions[0]!.by).toBe('Mamãe');
    expect(st.meds[0]!.nextAt).toBe('2027-02-10T19:00:00.000Z');
    // Hora da próxima dose: um aviso só
    const sent: string[] = [];
    s.notify = (t) => sent.push(t);
    now.set('2027-02-10T19:05:00Z');
    s.check();
    s.check();
    expect(sent.filter((t) => t === 'Hora do Paracetamol')).toHaveLength(1);
    // Contagem do dia, no fuso da casa
    s.addLog({ kind: 'mamada', value: 15, detail: 'peito esquerdo' }, 'u2');
    s.addLog({ kind: 'fralda', value: null, detail: null }, 'u1');
    st = s.status('u1');
    expect(st.myRole).toBe('papai');
    expect(st.today).toMatchObject({ mamadas: 1, fraldas: 1 });
    expect(s.localIso('2027-02-10', '14:30')).toBe('2027-02-10T17:30:00.000Z');
  });

  it('o papai escolhe uma vez; o celular da mamãe já entra como Mamãe', () => {
    const s = new LuizaService(tmp(), 'America/Sao_Paulo', clock(), { due: '2027-01-27' });
    expect(s.status('dan').myRole).toBeNull();
    s.setRole('dan', 'papai');
    expect(s.status('esposa').myRole).toBe('mamae');
    expect(s.addQuestion('Pode tomar café?', 'esposa').item.by).toBe('Mamãe');
    expect(s.addQuestion('Até quando viajar?', 'dan').item.by).toBe('Papai');
  });

  it('vacinas da gestante: um aviso só com todas; ligada tarde da noite espera o dia seguinte', () => {
    const now = clock('2026-12-06T02:28:00Z'); // sáb 23h28 em SP
    const s = new LuizaService(tmp(), 'America/Sao_Paulo', now, { due: '2027-01-27' });
    const sent: [string, string][] = [];
    s.notify = (t, b) => sent.push([t, b]);
    s.check();
    expect(sent).toHaveLength(0);
    now.set('2026-12-06T12:05:00Z'); // 9h05
    s.check();
    s.check();
    const v = sent.filter(([t]) => /vacina/i.test(t));
    expect(v).toHaveLength(1);
    expect(v[0]![0]).toMatch(/^\d+ vacinas da gestante$/);
    expect(v[0]![1]).toMatch(/Influenza.*dTpa|dTpa.*Influenza/);
    now.set('2026-12-07T12:05:00Z'); // dia seguinte: nada repetido
    s.check();
    expect(sent.filter(([t]) => /vacina/i.test(t))).toHaveLength(1);
  });

  it('avisos da consulta: na véspera na hora escolhida e horas antes, uma vez só', () => {
    const now = clock('2026-12-11T13:00:00Z'); // 10h em SP
    const s = new LuizaService(tmp(), 'America/Sao_Paulo', now, { due: '2027-01-27' });
    s.addAgenda({ kind: 'consulta', title: 'Consulta pré-natal', date: '2026-12-12', time: '09:00', place: null, note: null });
    s.addQuestion('Até quando pode viajar?');
    const sent: [string, string][] = [];
    s.notify = (t, b) => sent.push([t, b]);
    s.check();
    expect(sent.filter(([t]) => t.startsWith('Consulta'))).toHaveLength(0); // véspera só às 20h
    now.set('2026-12-11T23:05:00Z'); // 20h05
    s.check();
    s.check();
    const c = sent.filter(([t]) => t === 'Consulta pré-natal amanhã');
    expect(c).toHaveLength(1);
    expect(c[0]![1]).toContain('1 pergunta anotada');
    now.set('2026-12-12T10:10:00Z'); // 7h10, 2h antes das 9h
    s.check();
    expect(sent.filter(([t]) => t === 'Consulta pré-natal às 09:00')).toHaveLength(1);
    // Mudando o tempo: véspera às 18h e 1 hora antes
    const s2 = new LuizaService(tmp(), 'America/Sao_Paulo', clock('2026-12-11T21:30:00Z'), { due: '2027-01-27' });
    s2.setAlerts({ consulta: { on: true, dayBefore: '18:00', hoursBefore: 1 } });
    s2.addAgenda({ kind: 'exame', title: 'Ultrassom', date: '2026-12-12', time: '14:30', place: 'Clínica', note: null });
    const got: string[] = [];
    s2.notify = (t) => got.push(t);
    s2.check();
    expect(got).toContain('Ultrassom amanhã');
    // Desligado: nada
    const s3 = new LuizaService(tmp(), 'America/Sao_Paulo', clock('2026-12-11T23:30:00Z'), { due: '2027-01-27' });
    s3.setAlerts({ consulta: { on: false } });
    s3.addAgenda({ kind: 'consulta', title: 'X', date: '2026-12-12', time: null, place: null, note: null });
    const none: string[] = [];
    s3.notify = (t) => none.push(t);
    s3.check();
    expect(none.filter((t) => t.startsWith('X'))).toHaveLength(0);
  });

  it('remédio antes da hora e de novo se ninguém deu; mamada depois de X horas, com silêncio à noite', () => {
    const now = clock('2027-02-10T13:00:00Z');
    const s = new LuizaService(tmp(), 'America/Sao_Paulo', now, { due: '2027-01-27' });
    s.setBirth({ date: '2027-01-26', time: null, weight: null, length: null, head: null });
    s.setAlerts({ remedio: { on: true, minutesBefore: 10, repeatMin: 20 }, mamada: { on: true, everyHours: 2.5, quietFrom: '23:00', quietTo: '06:00' } });
    const med = s.saveMed({ name: 'Paracetamol', dose: null, everyHours: 6, until: null, active: true }).meds[0]!;
    s.addLog({ kind: 'remedio', value: null, detail: null, medId: med.id }); // 10h → próxima 16h
    s.addLog({ kind: 'mamada', value: 10, detail: 'peito direito' }); // 10h
    const sent: string[] = [];
    s.notify = (t) => sent.push(t);
    now.set('2027-02-10T15:20:00Z'); // 12h20: 2h20 depois da mamada
    s.check();
    expect(sent).not.toContain('Hora de mamar?');
    now.set('2027-02-10T15:31:00Z'); // 12h31
    s.check();
    s.check();
    expect(sent.filter((t) => t === 'Hora de mamar?')).toHaveLength(1);
    now.set('2027-02-10T18:51:00Z'); // 15h51: 9 min antes da dose
    s.check();
    expect(sent).toContain('Paracetamol às 16:00');
    now.set('2027-02-10T19:21:00Z'); // 16h21: ninguém deu
    s.check();
    s.check();
    expect(sent.filter((t) => t === 'Ainda falta o Paracetamol')).toHaveLength(1);
    // De madrugada não avisa a mamada
    now.set('2027-02-11T01:05:00Z');
    s.addLog({ kind: 'mamada', value: null, detail: null, at: '2027-02-11T01:00:00.000Z' }); // 22h
    now.set('2027-02-11T04:00:00Z'); // 1h da manhã
    const before = sent.length;
    s.check();
    expect(sent.slice(before)).not.toContain('Hora de mamar?');
    expect(s.status().alerts.mamada.everyHours).toBe(2.5);
  });
});

describe('Luiza: câmera do quarto', () => {
  it('acha o par temperatura + umidade da câmera e deixa bateria de fora', () => {
    const st = (entity_id: string, friendly_name: string, unit: string, device_class?: string, state = '1') => ({ entity_id, state, attributes: { friendly_name, unit_of_measurement: unit, device_class } });
    const r = roomSensors([
      st('sensor.sala_temperatura', 'Sala Temperatura', '°C', 'temperature', '26'),
      st('sensor.camera_luiza_temperatura', 'Câmera Luiza Temperatura', '°C', undefined, '23.4'),
      st('sensor.camera_luiza_umidade', 'Câmera Luiza Umidade', '%', undefined, '58'),
      st('sensor.camera_luiza_bateria', 'Câmera Luiza Bateria', '%', 'battery'),
      st('sensor.celular_nivel_de_bateria', 'Celular Nível de bateria', '%'),
    ] as never);
    expect(r.temp[0]!.id).toBe('sensor.camera_luiza_temperatura');
    expect(r.hum.map((h) => h.id)).toEqual(['sensor.camera_luiza_umidade']);
    expect(r.suggest).toEqual({ temp: 'sensor.camera_luiza_temperatura', hum: 'sensor.camera_luiza_umidade', name: 'Câmera Luiza Temperatura' });
  });
});

describe('Luiza: rotas', () => {
  it('com login; registra, marca, apaga e lê o quarto', async () => {
    ctx = await makeApp();
    let r = await ctx.inject('GET', '/api/luiza');
    expect(r.status).toBe(200);
    expect(r.json.phase).toBe('sem_data');
    r = await ctx.inject('PUT', '/api/luiza/profile', { due: '2027-01-27' });
    expect(r.json.phase).toBe('gestacao');
    r = await ctx.inject('PUT', '/api/luiza/role', { role: 'papai' });
    expect(r.json.myRole).toBe('papai');
    r = await ctx.inject('POST', '/api/luiza/questions', { text: 'Pode tomar café?' });
    const q = r.json.questions[0];
    expect(q.by).toBe('Papai');
    r = await ctx.inject('PUT', `/api/luiza/questions/${q.id}/done`, { done: true });
    expect(r.json.questions[0].done).toBe(true);
    const bag = r.json.bag[0];
    r = await ctx.inject('PUT', `/api/luiza/bag/${bag.id}/done`, { done: true });
    expect(r.json.bag[0]).toMatchObject({ done: true, by: 'Papai' });
    r = await ctx.inject('POST', '/api/luiza/agenda', { kind: 'consulta', title: 'Pré-natal', date: '2026-12-12', time: '09:00' });
    expect(r.json.agenda[0].title).toBe('Pré-natal');
    r = await ctx.inject('DELETE', `/api/luiza/agenda/${r.json.agenda[0].id}`);
    expect(r.json.agenda).toHaveLength(0);
    expect((await ctx.inject('POST', '/api/luiza/agenda', { kind: 'x', title: 'a', date: '2026-12-12' })).status).toBe(400);
    r = await ctx.inject('GET', '/api/luiza/curves/weight');
    expect(r.json.p50.length).toBe(r.json.days.length);
    // Quarto: sensores do Home Assistant (só leitura)
    r = await ctx.inject('GET', '/api/luiza/sensors');
    expect(r.json.temp.map((s: { id: string }) => s.id)).toContain('sensor.temperatura_quarto');
    await ctx.inject('PUT', '/api/luiza/room', { temp: 'sensor.temperatura_quarto', hum: null });
    r = await ctx.inject('GET', '/api/luiza/room');
    expect(r.json).toEqual({ temp: 23.5, hum: null, camera: null });
    // Câmera do quarto: só câmeras (camera.*)
    r = await ctx.inject('PUT', '/api/luiza/camera', { camera: 'camera.luiza' });
    expect(r.json.room.camera).toBe('camera.luiza');
    expect(r.json.room.temp).toBe('sensor.temperatura_quarto');
    expect((await ctx.inject('PUT', '/api/luiza/camera', { camera: 'lock.porta' })).status).toBe(400);
    r = await ctx.inject('PUT', '/api/luiza/estimate', { estimate: { date: '2026-12-01', weight: 1.8, length: 42 } });
    expect(r.status).toBe(200);
    expect(r.json.profile.estimate).toMatchObject({ weight: 1.8, length: 42 });
    expect((await ctx.inject('PUT', '/api/luiza/room', { temp: 'light.luz_da_sala', hum: null })).status).toBe(400);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/luiza' })).statusCode).toBe(401);
  });
});
