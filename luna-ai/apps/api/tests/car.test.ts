import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CarService, PRESETS, addMonths, itemStatus } from '../src/modules/car/car.service';
import { makeApp, type TestCtx } from './helpers';

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'car-'));
  dirs.push(d);
  return d;
};
let ctx: TestCtx | undefined;
afterEach(async () => {
  await ctx?.app.close();
  ctx = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const oil = { ...PRESETS.oil!, id: 'a1b2c3d4e5f6', lastKm: 10000, lastDate: '2026-06-01', dueDate: null, note: null };

describe('Carro: cálculo do que vence', () => {
  it('km e tempo: avisa perto do km, atrasa ao passar e usa o que vier primeiro', () => {
    expect(itemStatus(oil, 15000, 1000, '2026-07-01').level).toBe('ok');
    const warn = itemStatus(oil, 19300, 1000, '2026-07-01');
    expect(warn).toMatchObject({ level: 'warn', nextKm: 20000, kmLeft: 700 });
    expect(itemStatus(oil, 20400, 1000, '2026-07-01')).toMatchObject({ level: 'late' });
    // pouco km, mas passou de 12 meses
    expect(itemStatus(oil, 12000, 1000, '2027-06-05').level).toBe('late');
    // sem saber a última troca: “informar”
    expect(itemStatus({ ...oil, lastKm: null, lastDate: null }, 12000, 1000, '2026-07-01').level).toBe('unknown');
  });
  it('data fixa (seguro) e soma de meses no fim do mês', () => {
    const ins = { ...PRESETS.insurance!, id: 'b1b2c3d4e5f6', lastKm: null, lastDate: null, dueDate: '2026-12-20', note: null };
    expect(itemStatus(ins, 0, 1000, '2026-12-10')).toMatchObject({ level: 'warn', daysLeft: 10 });
    expect(itemStatus(ins, 0, 1000, '2026-12-21').level).toBe('late');
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
  });
});

describe('Carro: serviço', () => {
  it('pré-cadastro para conferir; registrar serviço zera os itens e avança a data fixa; avisos uma vez só', () => {
    let now = new Date('2026-12-03T13:00:00Z');
    const dir = tmp();
    const car = new CarService(dir, 'America/Sao_Paulo', () => now, true);
    let st = car.status();
    expect(st.car?.model).toBe('Peugeot 2008');
    expect(st.review).toBe(true);
    expect(st.items.map((i) => i.icon)).toContain('droplet');

    st = car.setCar({ model: 'Peugeot 2008', year: 2022, nickname: null, color: 'Cinza', plateEnd: '7', uf: 'sp', insurer: null, km: 19400, insuranceDue: '2026-12-15' });
    expect(st.review).toBe(false);
    const o = st.items.find((i) => i.icon === 'droplet')!;
    car.saveItem({ ...o, lastKm: 10000, lastDate: '2026-03-01' });
    expect(() => car.setKm(100)).toThrow();

    const sent: string[] = [];
    car.notify = (title, _b, tag) => sent.push(`${tag}|${title}`);
    car.check();
    expect(sent.some((s) => s.startsWith(`carro-${o.id}|`) && s.includes('chegando'))).toBe(true);
    expect(sent.some((s) => s.includes('Seguro'))).toBe(true);
    const n = sent.length;
    now = new Date('2026-12-04T13:00:00Z');
    car.check();
    expect(sent.length).toBe(n); // mesmo aviso não repete

    const ins = car.status().items.find((i) => i.icon === 'shield')!;
    const r = car.addService({ date: '2026-12-04', km: 19500, itemIds: [o.id, ins.id], extra: 'lâmpada', cost: 450, place: 'Oficina', note: null });
    expect(r.record.names).toEqual(expect.arrayContaining(['lâmpada']));
    const after = r.status;
    expect(after.items.find((i) => i.id === o.id)).toMatchObject({ lastKm: 19500, level: 'ok', nextKm: 29500 });
    expect(after.items.find((i) => i.id === ins.id)!.dueDate).toBe('2027-12-15');
    expect(after.stats.yearCost).toBe(450);
    expect(after.car!.km).toBe(19500);

    // a Luna acha o item pelas palavras do usuário
    expect(car.findItems(['óleo']).found.map((i) => i.id)).toEqual([o.id]);

    // continua salvo em disco
    expect(new CarService(dir).status().services).toHaveLength(1);
  });
});

describe('Carro: rotas', () => {
  it('cadastra, atualiza km, registra serviço com foto da nota e exige login', async () => {
    // A pasta de dados dos testes é a mesma para todos: tira o carro deixado por outro arquivo
    rmSync(join(__dirname, '.tmp', 'car.json'), { force: true });
    ctx = await makeApp();
    let r = await ctx.inject('PUT', '/api/car', { model: 'Peugeot 2008', km: 12000, plateEnd: '7', uf: 'sp', presets: ['oil', 'insurance'] });
    expect(r.status).toBe(200);
    expect(r.json.car).toMatchObject({ model: 'Peugeot 2008', uf: 'SP', km: 12000 });
    expect((await ctx.inject('PUT', '/api/car', { model: 'X', km: 1, plateEnd: 'ABC1234' })).status).toBe(400);
    expect((await ctx.inject('POST', '/api/car/km', { km: 12500 })).json.car.km).toBe(12500);
    const oilId = r.json.items.find((i: { icon: string }) => i.icon === 'droplet').id;
    r = await ctx.inject('POST', '/api/car/services', { date: '2026-12-01', km: 12500, itemIds: [oilId], cost: 280, place: null, note: null });
    expect(r.status).toBe(200);
    expect(r.json.created).toMatch(/^[a-f0-9]{12}$/);
    const id = r.json.created;

    const b = '----carro';
    const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 1)]);
    const payload = Buffer.concat([Buffer.from(`--${b}\r\ncontent-disposition: form-data; name="photo"; filename="n.jpg"\r\ncontent-type: image/jpeg\r\n\r\n`), jpg, Buffer.from(`\r\n--${b}--\r\n`)]);
    const up = await ctx.app.inject({ method: 'POST', url: `/api/car/services/${id}/photo`, payload, headers: { cookie: ctx.cookies, 'x-csrf-token': ctx.csrf, 'content-type': `multipart/form-data; boundary=${b}` } });
    expect(up.statusCode).toBe(200);
    expect(up.json().services.find((s: { id: string }) => s.id === id).photo).toBe(true);
    const got = await ctx.app.inject({ method: 'GET', url: `/api/car/services/${id}/photo`, headers: { cookie: ctx.cookies } });
    expect(got.headers['content-type']).toBe('image/jpeg');

    expect((await ctx.app.inject({ method: 'GET', url: '/api/car' })).statusCode).toBe(401);
    expect((await ctx.inject('DELETE', `/api/car/services/${id}`)).status).toBe(200);
  });
});

describe('Carro: app separado do iPhone', () => {
  it('/carro/app sai do servidor com o manifesto, o ícone e o nome do Carro', async () => {
    ctx = await makeApp({ LUNA_WEB_DIST: join(__dirname, '../../web/dist') });
    const r = await ctx.app.inject({ method: 'GET', url: '/carro/app' });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('href="/carro.webmanifest"');
    expect(r.body).toContain('href="/carro/icon-180.png"');
    expect(r.body).toContain('content="Carro"');
    expect(r.body).toContain('<title>Carro</title>');
    expect(r.body).not.toContain('manifest.webmanifest');
    const home = await ctx.app.inject({ method: 'GET', url: '/' });
    expect(home.body).toContain('manifest.webmanifest');
    expect((await ctx.app.inject({ method: 'GET', url: '/carro.webmanifest' })).json()).toMatchObject({ start_url: '/carro/app', name: 'Carro' });
  });
});
