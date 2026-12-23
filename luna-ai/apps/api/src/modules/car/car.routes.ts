import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { cookieOrToken, requireAuth } from '../../middleware/auth';
import { AppError } from '../../lib/errors';
import { checkJpeg, PRESETS } from './car.service';
import { FUEL_KINDS } from './car.fuel';
import { OBD_SAFE, parseObd } from './car.obd';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida.');
const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => (v ? v : null));
const km = z.number().int().min(0).max(2_000_000);
const id = z.object({ id: z.string().regex(/^[a-f0-9]{12}$/) });

const carBody = z.object({
  model: z.string().trim().min(1).max(60),
  year: z.number().int().min(1950).max(2100).nullable().optional().transform((v) => v ?? null),
  nickname: text(40),
  color: text(40),
  plateEnd: z
    .string()
    .trim()
    .regex(/^\d?$/, 'Final da placa: um número.')
    .nullable()
    .optional()
    .transform((v) => (v ? v : null)),
  uf: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{0,2}$/)
    .nullable()
    .optional()
    .transform((v) => (v ? v.toUpperCase() : null)),
  insurer: text(40),
  /** Capacidade do tanque (litros), para a ponte do carro calcular litros e consumo */
  tankL: z.number().int().min(10).max(150).nullable().optional().transform((v) => v ?? null),
  insuranceDue: date.nullable().optional(),
  km,
  presets: z.array(z.enum(Object.keys(PRESETS) as [string, ...string[]])).max(12).optional(),
});

const itemBody = z.object({
  id: z.string().regex(/^[a-f0-9]{12}$/).optional(),
  name: z.string().trim().min(1).max(50),
  icon: z.enum(['droplet', 'disc', 'wrench', 'brake', 'battery', 'shield', 'file', 'filter', 'wind', 'belt', 'car']),
  mode: z.enum(['both', 'km', 'date']),
  everyKm: km.min(100).nullable(),
  everyMonths: z.number().int().min(1).max(120).nullable(),
  lastKm: km.nullable(),
  lastDate: date.nullable(),
  dueDate: date.nullable(),
  warnKm: km.max(20_000),
  warnDays: z.number().int().min(0).max(120),
  push: z.boolean(),
  home: z.boolean(),
  note: text(200),
});

const serviceBody = z.object({
  date,
  km: km.nullable(),
  itemIds: z.array(z.string().regex(/^[a-f0-9]{12}$/)).max(20),
  extra: text(60),
  cost: z.number().min(0).max(1_000_000).nullable(),
  place: text(60),
  note: text(300),
});

const money = (max: number) => z.number().positive().max(max).nullable().optional().transform((v) => v ?? null);
const fuelBody = z.object({
  date,
  km: km.nullable().optional().transform((v) => v ?? null),
  liters: money(300),
  total: money(5000),
  price: money(20),
  fuel: z.enum(FUEL_KINDS as [string, ...string[]]).transform((v) => v as (typeof FUEL_KINDS)[number]),
  full: z.boolean(),
  place: text(60),
});

/** Carro: situação, cadastro, km, plano de manutenção e serviços feitos (todos da casa). */
export async function carRoutes(app: FastifyInstance) {
  const { car } = app.services;
  app.get('/api/car', { preHandler: requireAuth }, async () => car.status());
  // Ponte do carro: o app Luna do tablet manda as respostas cruas do adaptador OBD2 (só leitura)
  const obdBody = z.object({
    answers: z.array(z.object({ cmd: z.string().regex(OBD_SAFE, 'Pedido não permitido.'), out: z.string().max(4000) })).min(1).max(40),
    name: z.string().trim().max(40).nullable().optional(),
    rssi: z.number().int().min(-127).max(20).nullable().optional(),
  });
  app.post('/api/car/obd', { preHandler: cookieOrToken, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const b = obdBody.parse(req.body);
    return { ok: true, obd: car.obdReport(parseObd(b.answers, { name: b.name ?? null, rssi: b.rssi ?? null })) };
  });
  app.get('/api/car/summary', { preHandler: requireAuth }, async () => ({ summary: car.homeSummary() }));
  app.put('/api/car', { preHandler: requireAuth }, async (req) => car.setCar(carBody.parse(req.body)));
  app.post('/api/car/km', { preHandler: requireAuth }, async (req) => car.setKm(z.object({ km }).parse(req.body).km));
  app.put('/api/car/items', { preHandler: requireAuth }, async (req) => {
    const b = itemBody.parse(req.body);
    if (b.mode !== 'date' && !b.everyKm && !b.everyMonths) throw new AppError(400, 'Informe a cada quantos km ou meses.', 'bad_request');
    if (b.mode === 'km' && !b.everyKm) throw new AppError(400, 'Informe a cada quantos km.', 'bad_request');
    return car.saveItem(b);
  });
  app.delete('/api/car/items/:id', { preHandler: requireAuth }, async (req) => car.removeItem(id.parse(req.params).id));
  app.post('/api/car/services', { preHandler: requireAuth }, async (req) => {
    const r = car.addService(serviceBody.parse(req.body));
    return { ...r.status, created: r.record.id };
  });
  app.delete('/api/car/services/:id', { preHandler: requireAuth }, async (req) => car.removeService(id.parse(req.params).id));
  app.post('/api/car/services/:id/photo', { preHandler: requireAuth }, async (req) => {
    const { id: sid } = id.parse(req.params);
    const file = await req.file();
    if (!file) throw new AppError(400, 'Nenhuma foto enviada.', 'no_photo');
    return car.savePhoto(sid, await file.toBuffer());
  });
  app.get('/api/car/services/:id/photo', { preHandler: requireAuth }, async (req, reply) => {
    const buf = await car.photo(id.parse(req.params).id);
    return reply.header('content-type', 'image/jpeg').header('cache-control', 'private, max-age=86400').send(buf);
  });

  // Onde estacionei: pelo app (GPS do celular, com login) ou pelo Atalho do iPhone (chave da Siri)
  const coord = z.union([z.number(), z.string().transform((v) => Number(v.trim().replace(',', '.')))]).pipe(z.number().finite());
  const parkBody = z.object({ lat: coord, lon: coord, acc: z.union([z.number(), z.string().transform((v) => Number(v.replace(',', '.')))]).pipe(z.number().min(0).max(100_000)).nullable().optional() });
  const homeOf = async (userId: string) => {
    const h = (await app.services.settings.get(userId)).homeLocation;
    return h ? { lat: h.latitude, lon: h.longitude } : null;
  };
  app.post('/api/car/parked', { preHandler: requireAuth }, async (req) => {
    const b = parkBody.parse(req.body);
    return car.park({ lat: b.lat, lon: b.lon, acc: b.acc ?? null, via: 'app', userId: req.user!.id }, await homeOf(req.user!.id));
  });
  app.put('/api/car/backseat', { preHandler: requireAuth }, async (req) => car.setBackSeat(z.object({ mode: z.enum(['auto', 'on', 'off']) }).parse(req.body).mode));
  // Chamado pelo app Atalhos quando o iPhone desconecta do carro. Responde texto (o Atalho não precisa ler).
  app.post('/api/car/parked/atalho', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    try {
      const user = await app.services.siri.resolve(req.headers.authorization);
      const b = parkBody.parse(req.body ?? {});
      const st = car.park({ lat: b.lat, lon: b.lon, acc: b.acc ?? null, via: 'atalho', userId: user.id }, await homeOf(user.id));
      const p = st.parked!;
      return reply.type('text/plain; charset=utf-8').send(p.home ? 'Carro em casa.' : p.distM != null ? `Carro guardado a ${(p.distM / 1000).toFixed(1).replace('.', ',')} km de casa.` : 'Local do carro guardado.');
    } catch (err) {
      const status = err instanceof AppError ? err.statusCode : err instanceof z.ZodError ? 400 : 500;
      if (status === 500) req.log.error({ err }, 'car parked atalho');
      return reply.code(status).type('text/plain; charset=utf-8').send(err instanceof AppError ? err.message : status === 400 ? 'Localização inválida.' : 'Erro ao guardar o local do carro.');
    }
  });

  // Abastecimentos
  app.post('/api/car/fuel', { preHandler: requireAuth }, async (req) => {
    const r = car.addFuel(fuelBody.parse(req.body));
    car.askKmAfterFuel(r.record);
    return { ...r.status, created: r.record.id };
  });
  app.delete('/api/car/fuel/:id', { preHandler: requireAuth }, async (req) => car.removeFuel(id.parse(req.params).id));
  app.post('/api/car/fuel/:id/photo', { preHandler: requireAuth }, async (req) => {
    const { id: fid } = id.parse(req.params);
    const file = await req.file();
    if (!file) throw new AppError(400, 'Nenhuma foto enviada.', 'no_photo');
    return car.saveFuelPhoto(fid, await file.toBuffer());
  });
  app.get('/api/car/fuel/:id/photo', { preHandler: requireAuth }, async (req, reply) => {
    const buf = await car.fuelPhoto(id.parse(req.params).id);
    return reply.header('content-type', 'image/jpeg').header('cache-control', 'private, max-age=86400').send(buf);
  });
  // Lê a foto do visor da bomba (não guarda nada: a foto só fica salva se o abastecimento for salvo)
  app.post('/api/car/fuel/read', { preHandler: requireAuth, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const file = await req.file();
    if (!file) throw new AppError(400, 'Nenhuma foto enviada.', 'no_photo');
    const buf = await file.toBuffer();
    checkJpeg(buf);
    return car.readPump(buf);
  });
}
