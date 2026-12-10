import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth';
import { AppError } from '../../lib/errors';
import { checkJpeg } from '../car/car.service';
import type { HaState } from '../../integrations/home-assistant/types';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida.');
const time = z.string().regex(/^\d{2}:\d{2}$/, 'Hora inválida.');
const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => (v ? v : null));
const num = (min: number, max: number) => z.number().min(min).max(max).nullable().optional().transform((v) => v ?? null);
const id = z.object({ id: z.string().regex(/^[a-z0-9]{6,12}$/) });
const entity = z
  .string()
  .regex(/^sensor\.[a-z0-9_]+$/)
  .nullable();

const profileBody = z.object({ name: z.string().trim().min(1).max(30).optional(), due: date.nullable().optional(), lunaAccess: z.boolean().optional() });
const birthBody = z
  .object({ date, time: time.nullable().optional().transform((v) => v ?? null), weight: num(0.3, 8), length: num(25, 70), head: num(20, 45) })
  .nullable();
const agendaBody = z.object({
  kind: z.enum(['consulta', 'exame', 'outro']),
  title: z.string().trim().min(1).max(60),
  date,
  time: time.nullable().optional().transform((v) => v ?? null),
  place: text(60),
  note: text(300),
});
const growthBody = z.object({ date, weight: num(0.3, 40), length: num(25, 130), head: num(20, 60) });
const logBody = z.object({
  kind: z.enum(['mamada', 'fralda', 'sono', 'remedio', 'febre']),
  at: z.string().datetime({ offset: true }).nullable().optional(),
  value: num(0, 1440),
  detail: text(80),
  medId: z.string().regex(/^[a-f0-9]{12}$/).nullable().optional(),
});
const medBody = z.object({
  id: z.string().regex(/^[a-f0-9]{12}$/).optional(),
  name: z.string().trim().min(1).max(40),
  dose: text(40),
  everyHours: z.number().min(1).max(72),
  until: date.nullable().optional().transform((v) => v ?? null),
  active: z.boolean(),
});
const vaccineBody = z.object({
  who: z.enum(['mae', 'bebe']),
  name: z.string().trim().min(1).max(60),
  ageDays: z.number().int().min(0).max(6000).nullable().optional().transform((v) => v ?? null),
  fromWeek: z.number().int().min(0).max(42).nullable().optional().transform((v) => v ?? null),
  note: text(80),
});

const gluBody = z.object({
  at: z.string().datetime({ offset: true }).nullable().optional(),
  value: z.number().int('Valor inteiro em mg/dL.').min(20, 'Valor fora do possível (20 a 600 mg/dL).').max(600, 'Valor fora do possível (20 a 600 mg/dL).'),
  moment: z.enum(['jejum', 'cafe', 'almoco', 'jantar', 'dormir', 'outro']),
  note: text(120),
  source: z.enum(['foto', 'digitado']).default('digitado'),
});
const hhmmRe = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Hora inválida.');
const reminder = z.object({ on: z.boolean(), at: hhmmRe });
const gluSettingsBody = z
  .object({
    fasting: z.number().int().min(60).max(200),
    after1h: z.number().int().min(80).max(250),
    after2h: z.number().int().min(80).max(250),
    afterHours: z.union([z.literal(1), z.literal(2)]),
    reminders: z.object({ jejum: reminder, cafe: reminder, almoco: reminder, jantar: reminder }).partial(),
    notifyPapai: z.boolean(),
  })
  .partial();

const cols = ['agenda', 'questions', 'bag', 'vaccines', 'growth', 'logs', 'meds', 'milestones', 'glucose'] as const;
const uid = (req: FastifyRequest) => req.user?.id ?? null;

/** Lê temperatura e umidade dos sensores escolhidos (Home Assistant) */
function roomReading(states: HaState[], room: { temp: string | null; hum: string | null }) {
  const val = (e: string | null) => {
    const s = e ? states.find((x) => x.entity_id === e) : undefined;
    const n = s ? Number(s.state) : NaN;
    return Number.isFinite(n) ? n : null;
  };
  return { temp: val(room.temp), hum: val(room.hum) };
}

/** Sensores de temperatura e umidade do Home Assistant, os do quarto primeiro, e o par sugerido */
export function roomSensors(states: HaState[]) {
  // % também é bateria, sinal, CPU…: fora da lista de umidade
  const notRoom = /bateria|battery|sinal|signal|wifi|rssi|cpu|disco|disk|mem[oó]ria|memory|load|uso|usage|brilho|bright|volume|progress|toner/i;
  // O que parece ser do quarto dela (a câmera do quarto costuma ter temperatura e umidade)
  const roomish = /luiza|beb[eê]|baby|ber[cç]o|nursery|quarto|c[aâ]mera|camera|cam\b|monitor/i;
  const plain = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const pick = (cls: string, unit: RegExp) =>
    states
      .filter((s) => {
        if (!s.entity_id.startsWith('sensor.')) return false;
        const dc = s.attributes?.device_class;
        if (dc === cls) return true;
        if (dc) return false;
        return unit.test(String(s.attributes?.unit_of_measurement ?? '')) && !notRoom.test(`${s.entity_id} ${String(s.attributes?.friendly_name ?? '')}`);
      })
      .map((s) => ({ id: s.entity_id, name: String(s.attributes?.friendly_name ?? s.entity_id), value: s.state }))
      .map((s) => ({ ...s, score: (roomish.test(plain(`${s.id} ${s.name}`)) ? 2 : 0) + (/luiza|beb|baby|berco|nursery/.test(plain(`${s.id} ${s.name}`)) ? 1 : 0) }))
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'pt-BR'));
  const temp = pick('temperature', /°C/);
  const hum = pick('humidity', /^%$/);
  // Sugestão: um par de temperatura e umidade do mesmo aparelho (mesmo começo de nome) que pareça do quarto
  const stem = (id: string) => id.replace(/^sensor\./, '').replace(/_?(temperatura|temperature|temp|umidade|humidity|humidade|hum)(_\d+)?$/, '');
  let suggest: { temp: string; hum: string | null; name: string } | null = null;
  for (const t of temp.filter((x) => x.score > 0)) {
    const h = hum.find((x) => stem(x.id) === stem(t.id));
    if (h || !suggest) suggest = { temp: t.id, hum: h?.id ?? null, name: t.name };
    if (h) break;
  }
  const strip = (a: typeof temp) => a.map(({ score: _s, ...x }) => x);
  return { temp: strip(temp), hum: strip(hum), suggest };
}

/** Luiza: gestação, vacinas, crescimento, rotina e marcos (mamãe e papai, cada um no seu login) */
export async function luizaRoutes(app: FastifyInstance) {
  const { luiza, ha, cameras } = app.services;
  /** Primeira vez: acha a câmera dela na lista da Luna (nome com Luiza, bebê, berço…) */
  const autoCamera = async () => {
    if (luiza.status().room.camera || luiza.cameraAuto) return;
    const list = await cameras.list().catch(() => null);
    if (!list) return;
    const plain = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const name = plain(luiza.name);
    const cam = list.find((c) => plain(c.name).includes(name)) ?? list.find((c) => /beb|baby|berco|nursery/.test(plain(c.name)));
    luiza.setCamera(cam?.entityId ?? null);
  };
  app.get('/api/luiza', { preHandler: requireAuth }, async (req) => luiza.status(uid(req)));
  app.put('/api/luiza/profile', { preHandler: requireAuth }, async (req) => luiza.setProfile(profileBody.parse(req.body), uid(req)));
  app.put('/api/luiza/birth', { preHandler: requireAuth }, async (req) => luiza.setBirth(z.object({ birth: birthBody }).parse(req.body).birth, uid(req)));
  app.put('/api/luiza/role', { preHandler: requireAuth }, async (req) => {
    const u = uid(req);
    if (!u) throw new AppError(400, 'Entre com seu usuário para escolher.', 'bad_request');
    return luiza.setRole(u, z.object({ role: z.enum(['mamae', 'papai']) }).parse(req.body).role);
  });
  app.get('/api/luiza/curves/:kind', { preHandler: requireAuth }, async (req) => luiza.curves(z.object({ kind: z.enum(['weight', 'length', 'head']) }).parse(req.params).kind));

  app.post('/api/luiza/agenda', { preHandler: requireAuth }, async (req) => luiza.addAgenda(agendaBody.parse(req.body), uid(req)).status);
  app.put('/api/luiza/agenda/:id', { preHandler: requireAuth }, async (req) => luiza.updateAgenda(id.parse(req.params).id, agendaBody.partial().extend({ done: z.boolean().optional() }).parse(req.body), uid(req)));
  app.post('/api/luiza/questions', { preHandler: requireAuth }, async (req) => luiza.addQuestion(z.object({ text: z.string().trim().min(1).max(160) }).parse(req.body).text, uid(req)).status);
  app.post('/api/luiza/bag', { preHandler: requireAuth }, async (req) => {
    const b = z.object({ group: z.enum(['luiza', 'pais', 'docs']), text: z.string().trim().min(1).max(60) }).parse(req.body);
    return luiza.addBag(b.group, b.text, uid(req));
  });
  app.put('/api/luiza/:col/:id/done', { preHandler: requireAuth }, async (req) => {
    const p = z.object({ col: z.enum(['questions', 'bag', 'agenda']), id: z.string().regex(/^[a-f0-9]{12}$/) }).parse(req.params);
    return luiza.toggle(p.col, p.id, z.object({ done: z.boolean() }).parse(req.body).done, uid(req));
  });
  app.put('/api/luiza/first/:key', { preHandler: requireAuth }, async (req) =>
    luiza.setFirstDay(z.object({ key: z.string().max(20) }).parse(req.params).key, z.object({ date: date.nullable() }).parse(req.body).date, uid(req)),
  );
  app.post('/api/luiza/vaccines', { preHandler: requireAuth }, async (req) => luiza.addVaccine(vaccineBody.parse(req.body), uid(req)));
  app.put('/api/luiza/vaccines/:id', { preHandler: requireAuth }, async (req) => luiza.setVaccine(id.parse(req.params).id, z.object({ doneDate: date.nullable() }).parse(req.body).doneDate, uid(req)));
  app.put('/api/luiza/growth/:id', { preHandler: requireAuth }, async (req) => luiza.updateGrowth(id.parse(req.params).id, growthBody.parse(req.body), uid(req)));
  const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Hora inválida.');
  app.put('/api/luiza/alerts', { preHandler: requireAuth }, async (req) =>
    luiza.setAlerts(
      z
        .object({
          consulta: z.object({ on: z.boolean(), dayBefore: hhmm.nullable(), hoursBefore: z.number().min(0.5).max(12).nullable() }).partial(),
          remedio: z.object({ on: z.boolean(), minutesBefore: z.number().int().min(0).max(120), repeatMin: z.number().int().min(0).max(180) }).partial(),
          mamada: z.object({ on: z.boolean(), everyHours: z.number().min(1).max(8), quietFrom: hhmm.nullable(), quietTo: hhmm.nullable() }).partial(),
          daily: z.object({ on: z.boolean(), at: hhmm }).partial(),
        })
        .partial()
        .parse(req.body) as never,
      uid(req),
    ),
  );
  app.put('/api/luiza/estimate', { preHandler: requireAuth }, async (req) =>
    luiza.setEstimate(z.object({ estimate: z.object({ date, weight: num(0.05, 6), length: num(5, 60) }).nullable() }).parse(req.body).estimate, uid(req)),
  );
  app.post('/api/luiza/growth', { preHandler: requireAuth }, async (req) => luiza.addGrowth(growthBody.parse(req.body), uid(req)).status);
  app.post('/api/luiza/logs', { preHandler: requireAuth }, async (req) => luiza.addLog(logBody.parse(req.body), uid(req)).status);
  app.put('/api/luiza/meds', { preHandler: requireAuth }, async (req) => luiza.saveMed(medBody.parse(req.body), uid(req)));
  app.post('/api/luiza/milestones', { preHandler: requireAuth }, async (req) => luiza.addMilestone(z.object({ date, text: z.string().trim().min(1).max(120) }).parse(req.body), uid(req)));
  // Controle glicêmico
  app.post('/api/luiza/glucose', { preHandler: requireAuth }, async (req) => luiza.addGlucose(gluBody.parse(req.body), uid(req)).status);
  app.put('/api/luiza/glucose/:id', { preHandler: requireAuth }, async (req) => luiza.updateGlucose(id.parse(req.params).id, gluBody.omit({ source: true }).partial().parse(req.body), uid(req)));
  app.put('/api/luiza/glucose-settings', { preHandler: requireAuth }, async (req) => luiza.setGluSettings(gluSettingsBody.parse(req.body), uid(req)));
  app.post('/api/luiza/glucose/read', { preHandler: requireAuth, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const file = await req.file();
    if (!file) throw new AppError(400, 'Nenhuma foto enviada.', 'no_photo');
    const buf = await file.toBuffer();
    checkJpeg(buf);
    return luiza.readGlucose(buf);
  });
  app.delete('/api/luiza/:col/:id', { preHandler: requireAuth }, async (req) => {
    const p = z.object({ col: z.enum(cols), id: z.string().regex(/^[a-z0-9]{6,12}$/) }).parse(req.params);
    return luiza.remove(p.col, p.id, uid(req));
  });

  // Quarto: sensores do Home Assistant escolhidos na tela (só leitura)
  app.get('/api/luiza/sensors', { preHandler: requireAuth }, async () => roomSensors(await ha.getStates().catch(() => [] as HaState[])));
  app.put('/api/luiza/room', { preHandler: requireAuth }, async (req) => luiza.setRoom(z.object({ temp: entity, hum: entity }).parse(req.body), uid(req)));
  app.put('/api/luiza/camera', { preHandler: requireAuth }, async (req) =>
    luiza.setCamera(z.object({ camera: z.string().regex(/^camera\.[a-z0-9_]+$/).nullable() }).parse(req.body).camera, uid(req)),
  );
  app.get('/api/luiza/room', { preHandler: requireAuth }, async () => {
    await autoCamera();
    let room = luiza.status().room;
    const camera = room.camera ?? null;
    if (!room.temp && !room.hum && luiza.roomAuto) return { temp: null, hum: null, camera };
    const states = await ha.getStates().catch(() => [] as HaState[]);
    // Primeira vez: temperatura e umidade da própria câmera do quarto; senão, um par de sensores que pareça do quarto
    if (!room.temp && !room.hum) {
      const info = camera ? ((await cameras.list().catch(() => [])).find((c) => c.entityId === camera)?.info ?? []) : [];
      const pick = (k: string) => info.find((i) => i.kind === k && /^sensor\.[a-z0-9_]+$/.test(i.entityId))?.entityId ?? null;
      const sug = pick('temperature') ? { temp: pick('temperature'), hum: pick('humidity') } : roomSensors(states).suggest;
      if (!sug?.temp || !sug.hum) return { temp: null, hum: null, camera };
      room = luiza.setRoom({ temp: sug.temp, hum: sug.hum }).room;
    }
    return { ...roomReading(states, room), camera };
  });
}
