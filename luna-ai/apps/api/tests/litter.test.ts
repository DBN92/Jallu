import { afterEach, describe, expect, it } from 'vitest';
import { chat, makeApp, type TestCtx } from './helpers';
import { parseIntent } from '../src/modules/ai/nlu';

let ctx: TestCtx;
afterEach(async () => ctx?.app.close());

const P = 'smart_cat_litter_box_ti';

/** A caixa como aparece no Home Assistant do usuário (Smart cat litter box Ti+, via Tuya). */
async function withBox() {
  ctx = await makeApp();
  const now = new Date().toISOString();
  const add = (entity_id: string, state: string, attributes: Record<string, unknown> = {}) => ctx.ha.states.set(entity_id, { entity_id, state, attributes, last_changed: now });
  add(`button.${P}_manual_clean`, 'unknown', { friendly_name: 'Smart cat litter box( Ti+) Manual clean' });
  add(`number.${P}_delay_clean_time`, '1.0', { friendly_name: 'Smart cat litter box( Ti+) Delay clean time', min: 1, max: 600, step: 1, unit_of_measurement: 's' });
  add(`sensor.${P}_cat_weight`, '5.2', { friendly_name: 'Smart cat litter box( Ti+) Cat weight', unit_of_measurement: 'kg', device_class: 'weight' });
  add(`sensor.${P}_excretion_duration`, '0', { unit_of_measurement: 's' });
  add(`sensor.${P}_excretion_times_day`, '0.0', { unit_of_measurement: 'times' });
  add(`sensor.${P}_status`, 'unknown', {});
  add(`switch.${P}_auto_clean`, 'off', { friendly_name: 'Smart cat litter box( Ti+) Auto clean' });
  fakeClock();
}

/** Simula o Home Assistant avisando uma mudança (como chega pelo WebSocket). */
async function change(entity: string, value: string) {
  const old = ctx.ha.states.get(entity)!;
  const next = { ...old, state: value };
  ctx.ha.states.set(entity, next);
  await ctx.app.services.litter.handleStateChanged({ entity_id: entity, old_state: old, new_state: next } as any);
}

/** Relógio de mentira: o tempo só anda quando o teste manda. */
let clock = Date.now();
const advance = (ms: number) => (clock += ms);
function fakeClock() {
  // Meio do dia fixo: o teste não pode virar a meia-noite sozinho (antes falhava de madrugada)
  clock = Date.parse('2026-12-05T15:00:00Z');
  ctx.app.services.litter.now = () => new Date(clock);
}

/** Uma visita, 10 min depois da anterior: peso → contador sobe → duração 5 s depois. */
async function visit(weight: string, count: number, seconds: string) {
  advance(10 * 60_000);
  await change(`sensor.${P}_cat_weight`, weight);
  advance(60_000); // o gato fica ~1 min
  await change(`sensor.${P}_excretion_times_day`, `${count}.0`);
  advance(3_000);
  await change(`sensor.${P}_excretion_duration`, seconds);
}

describe('Caixa de areia (Smart Life / Tuya)', () => {
  it('aparece como uma caixa só e some da lista de aparelhos', async () => {
    await withBox();
    const boxes = (await ctx.inject('GET', '/api/litter')).json;
    expect(boxes).toHaveLength(1);
    expect(boxes[0]).toMatchObject({ id: P, name: 'Caixa de areia', available: true, statusLabel: 'Disponível', autoClean: false, delaySeconds: 1, delayMax: 600, canClean: true, todayCount: 0 });
    expect(boxes[0].cats.map((c: any) => c.name)).toEqual(['Gato 1', 'Gato 2', 'Gato 3', 'Gato 4', 'Gato 5', 'Gato 6']);
    const devices = (await ctx.inject('GET', '/api/devices?all=1')).json as any[];
    expect(devices.filter((d) => d.entityId.includes(P))).toEqual([]);
  });

  it('registra cada visita, aprende o peso de cada gato e conta repetições do mesmo peso', async () => {
    await withBox();
    await ctx.inject('GET', '/api/litter');
    await visit('5.2', 1, '120'); // peso igual ao atual: não gera evento de peso, só o contador
    await visit('4.1', 2, '60');
    await visit('5.25', 3, '90'); // mesmo gato do primeiro
    advance(10 * 60_000);
    await change(`sensor.${P}_excretion_times_day`, '4.0'); // mesmo peso de novo: só o contador sobe
    // Peso que chega 4 s DEPOIS do contador (atraso da nuvem) corrige a visita certa
    advance(10 * 60_000);
    await change(`sensor.${P}_excretion_times_day`, '5.0');
    advance(4_000);
    await change(`sensor.${P}_cat_weight`, '4.05');
    // Outro gato entrando 20 s depois: o peso é do PRÓXIMO, não muda a visita anterior
    advance(20_000);
    await change(`sensor.${P}_cat_weight`, '3.7');
    const b = (await ctx.inject('GET', `/api/litter/${P}`)).json;
    expect(b.week.at(-1).count).toBe(5);
    expect(b.recent.map((v: any) => [v.catName, v.weightKg])).toEqual([['Gato 2', 4.05], ['Gato 1', 5.25], ['Gato 1', 5.25], ['Gato 2', 4.1], ['Gato 1', 5.2]]);
    expect(b.recent.map((v: any) => v.durationS)).toEqual([90, 90, 90, 60, 120]);
    const g1 = b.cats.find((c: any) => c.name === 'Gato 1');
    expect(g1.todayVisits).toBe(3);
    expect(g1.weightKg).toBeGreaterThan(5.2);
    expect(b.cats.find((c: any) => c.name === 'Gato 2')).toMatchObject({ todayVisits: 2 });
    // meia-noite: o contador volta a zero sem criar visita
    await change(`sensor.${P}_excretion_times_day`, '0.0');
    expect((await ctx.inject('GET', `/api/litter/${P}`)).json.recent).toHaveLength(5);
  });

  it('1ª visita da madrugada: a caixa pula de ontem (8) direto para 1, sem mandar o zero', async () => {
    await withBox();
    await ctx.inject('GET', '/api/litter');
    for (let i = 1; i <= 8; i++) await visit('5.2', i, '60');
    // vira o dia: 01:39 de 06/12 em São Paulo (04:39 UTC)
    clock = Date.parse('2026-12-06T04:38:00Z');
    await change(`sensor.${P}_cat_weight`, '7.0');
    advance(60_000);
    await change(`sensor.${P}_excretion_times_day`, '1.0');
    advance(3_000);
    await change(`sensor.${P}_excretion_duration`, '37');
    let b = (await ctx.inject('GET', `/api/litter/${P}`)).json;
    expect(b.recent[0]).toMatchObject({ weightKg: 7, durationS: 37 });
    expect(b.week.at(-1).count).toBe(1);
    // nuvem caiu e voltou: indisponível → 2 conta; indisponível → 2 de novo não duplica
    advance(20 * 60_000);
    await change(`sensor.${P}_excretion_times_day`, 'unavailable');
    await change(`sensor.${P}_cat_weight`, '4.1');
    await change(`sensor.${P}_excretion_times_day`, '2.0');
    await change(`sensor.${P}_excretion_times_day`, 'unavailable');
    advance(5 * 60_000);
    await change(`sensor.${P}_excretion_times_day`, '2.0');
    b = (await ctx.inject('GET', `/api/litter/${P}`)).json;
    expect(b.week.at(-1).count).toBe(2);
    expect(b.week.at(-2).count).toBe(8);
  });

  it('recupera do histórico do Home Assistant a visita que a Luna perdeu, sem duplicar', async () => {
    await withBox();
    await ctx.inject('GET', '/api/litter');
    await visit('5.2', 1, '60'); // registrada ao vivo (05/12)
    const live = (await ctx.inject('GET', `/api/litter/${P}`)).json.recent[0];
    const at = (iso: string, state: string) => ({ entity_id: '', state, last_changed: iso });
    const list = (id: string, pts: { state: string; last_changed: string }[]) => pts.map((x) => ({ ...x, entity_id: id }));
    ctx.ha.history = [
      list(`sensor.${P}_excretion_times_day`, [
        at('2026-12-05T15:00:00Z', '0.0'),
        at(live.at, '1.0'), // já gravada
        at('2026-12-05T20:00:00Z', 'unavailable'),
        at('2026-12-05T20:05:00Z', '1.0'), // voltou com o mesmo número: não é visita
        at('2026-12-05T22:00:00Z', '8.0'),
        at('2026-12-06T04:40:02Z', '1.0'), // 01:40 em São Paulo: a que faltou
      ]),
      list(`sensor.${P}_cat_weight`, [at('2026-12-05T15:00:00Z', '5.2'), at('2026-12-05T21:59:00Z', '4.1'), at('2026-12-06T04:40:02Z', '7.0')]),
      list(`sensor.${P}_excretion_duration`, [at('2026-12-05T15:00:00Z', '60'), at('2026-12-05T22:00:03Z', '50'), at('2026-12-06T04:40:05Z', '37')]),
    ];
    clock = Date.parse('2026-12-06T12:35:00Z');
    expect(await ctx.app.services.litter.recoverFromHistory()).toBe(2);
    expect(await ctx.app.services.litter.recoverFromHistory()).toBe(0); // de novo: nada duplicado
    const b = (await ctx.inject('GET', `/api/litter/${P}`)).json;
    expect(b.recent.map((v: any) => [v.at, v.weightKg, v.durationS])).toEqual([
      ['2026-12-06T04:40:02.000Z', 7, 37],
      ['2026-12-05T22:00:00.000Z', 4.1, 50],
      [live.at, 5.2, 60],
    ]);
  });

  it('sem nada no Home Assistant, recupera pelo registro da nuvem Tuya (o Diário do Smart Life)', async () => {
    await withBox();
    await ctx.inject('GET', '/api/litter');
    const t = (iso: string, v: number | null) => ({ t: Date.parse(iso), v });
    const litter = ctx.app.services.litter;
    litter.cloud = {
      clean: async () => '',
      setAuto: async () => '',
      autoState: async () => null,
      reportLogs: async () => ({
        times: [t('2026-12-05T23:00:00Z', 8), t('2026-12-06T04:40:02Z', 1)],
        weight: [t('2026-12-06T04:40:02Z', 7)],
        duration: [t('2026-12-06T04:39:22Z', 37)],
      }),
    };
    clock = Date.parse('2026-12-06T12:35:00Z');
    expect(await litter.recoverFromHistory(72, true)).toBe(1);
    expect(await litter.recoverFromHistory()).toBe(0);
    const b = (await ctx.inject('GET', `/api/litter/${P}`)).json;
    expect(b.recent[0]).toMatchObject({ at: '2026-12-06T04:40:02.000Z', weightKg: 7, durationS: 37 });
  });

  it('renomeia o gato e fixa o peso informado', async () => {
    await withBox();
    const cats = (await ctx.inject('GET', '/api/litter')).json[0].cats;
    await ctx.inject('PATCH', `/api/litter/cats/${cats[0].id}`, { name: 'Mia', weightKg: 3.6 });
    await visit('3.7', 1, '50');
    const b = (await ctx.inject('GET', `/api/litter/${P}`)).json;
    expect(b.cats[0]).toMatchObject({ name: 'Mia', weightKg: 3.6, weightSet: true, todayVisits: 1 });
    expect(b.lastVisit.catName).toBe('Mia');
  });

  it('limpa agora e liga a limpeza automática com espera segura', async () => {
    await withBox();
    await ctx.inject('POST', `/api/litter/${P}/clean`);
    expect(ctx.ha.calls.at(-1)).toMatchObject({ domain: 'button', service: 'press', data: { entity_id: `button.${P}_manual_clean` } });
    const r = await ctx.inject('POST', `/api/litter/${P}/auto`, { on: true, delaySeconds: 180 });
    expect(ctx.ha.calls.slice(-2)).toMatchObject([
      { domain: 'number', service: 'set_value', data: { entity_id: `number.${P}_delay_clean_time`, value: 180 } },
      { domain: 'switch', service: 'turn_on', data: { entity_id: `switch.${P}_auto_clean` } },
    ]);
    expect(r.json).toMatchObject({ autoClean: true, delaySeconds: 180 });
    expect((await ctx.inject('POST', `/api/litter/${P}/auto`, { on: true, delaySeconds: 99999 })).status).toBe(400);
    expect((await ctx.inject('POST', '/api/litter/caixa_que_nao_existe/clean')).status).toBe(404);
  });

  it('voz: só com autorização; entende limpar, ligar automático e perguntar', async () => {
    await withBox();
    await ctx.inject('GET', '/api/litter');
    let r = await chat(ctx, 'Luna, limpa a caixa de areia');
    expect(r.reply).toMatch(/não está autorizada/);
    expect(ctx.ha.calls).toHaveLength(0);
    await ctx.inject('POST', `/api/litter/${P}/voice`, { allowed: true });
    r = await chat(ctx, 'limpa a caixa de areia');
    expect(r.reply).toMatch(/Mandei a caixa de areia fazer a limpeza/);
    r = await chat(ctx, 'liga a limpeza automática da caixa de areia');
    expect(r.reply).toMatch(/ligada com espera de 3 min/);
    await visit('4.4', 1, '40');
    r = await chat(ctx, 'quantas vezes os gatos usaram a caixa de areia hoje?');
    expect(r.reply).toMatch(/usada 1 vez/);
    expect(r.reply).toMatch(/Gato 1/);
  });

  it('botão de limpar renomeado pelo Home Assistant: usa o que funciona, nunca o de restaurar a fábrica', async () => {
    await withBox();
    const set = (id: string, state: string, name: string) => ctx.ha.states.set(id, { entity_id: id, state, attributes: { friendly_name: name } });
    // o antigo ficou indisponível e o HA criou um novo com “_2”
    set(`button.${P}_manual_clean`, 'unavailable', 'Manual clean');
    set(`button.${P}_manual_clean_2`, 'unknown', 'Smart cat litter box( Ti+) Manual clean');
    set(`button.${P}_factory_reset`, 'unknown', 'Smart cat litter box( Ti+) Factory reset');
    expect((await ctx.inject('POST', `/api/litter/${P}/clean`)).status).toBe(200);
    expect(ctx.ha.calls.at(-1)).toMatchObject({ domain: 'button', service: 'press', data: { entity_id: `button.${P}_manual_clean_2` } });

    // sem “_2”, mas com outro nome que fala de limpeza
    ctx.ha.states.delete(`button.${P}_manual_clean_2`);
    set(`button.${P}_manual_cleaning`, 'unknown', 'Smart cat litter box( Ti+) Manual cleaning');
    expect((await ctx.inject('POST', `/api/litter/${P}/clean`)).status).toBe(200);
    expect(ctx.ha.calls.at(-1)).toMatchObject({ data: { entity_id: `button.${P}_manual_cleaning` } });

    // só sobrou o de restaurar: não aperta
    ctx.ha.states.delete(`button.${P}_manual_cleaning`);
    const r = await ctx.inject('POST', `/api/litter/${P}/clean`);
    expect(r.status).toBe(409);
    expect(ctx.ha.calls.some((c) => String(c.data.entity_id).includes('factory'))).toBe(false);
  });

  it('NLU separa caixa de areia do aspirador', () => {
    expect(parseIntent('limpa a caixa de areia')).toEqual({ type: 'litter', command: 'clean' });
    expect(parseIntent('desliga a limpeza automática da caixa dos gatos')).toEqual({ type: 'litter', command: 'auto_off' });
    expect(parseIntent('a caixa de areia está limpa?')).toEqual({ type: 'litter', command: 'status' });
    expect(parseIntent('aspira a casa')).toMatchObject({ type: 'vacuum' });
    expect(parseIntent('quando eu sair limpa a caixa de areia')).toBeNull();
  });

  it('entende mais jeitos de falar e NÃO manda o aspirador quando é a limpeza automática da caixa', () => {
    const c = (t: string) => parseIntent(t);
    expect(c('limpa a caixa')).toEqual({ type: 'litter', command: 'clean' });
    expect(c('aciona a limpeza da caixa de areia')).toEqual({ type: 'litter', command: 'clean' });
    // antes estes iam para o aspirador robô
    expect(c('ativa a limpeza automática')).toEqual({ type: 'litter', command: 'auto_on' });
    expect(c('liga a limpeza automática da caixa')).toEqual({ type: 'litter', command: 'auto_on' });
    expect(c('desliga a limpeza automática')).toEqual({ type: 'litter', command: 'auto_off' });
    expect(c('quantas vezes os gatos usaram a caixa hoje')).toEqual({ type: 'litter', command: 'status' });
    expect(c('quantas vezes o gato fez xixi hoje')).toEqual({ type: 'litter', command: 'status' });
    expect(c('quando limpou a caixa de areia')).toEqual({ type: 'litter', command: 'status' });
    // continuam sendo de outros aparelhos
    expect(c('liga a caixa')).toMatchObject({ type: 'device_power' });
    expect(c('liga a caixa de som')).toMatchObject({ type: 'device_power' });
    expect(c('manda o robô limpar a sala')).toMatchObject({ type: 'vacuum' });
    expect(c('liga a limpeza automática do aspirador')).toMatchObject({ type: 'vacuum' });
  });

  it('conta UMA visita quando o contador pula e não repete o mesmo aviso; apaga duplicadas antigas', async () => {
    await withBox();
    await ctx.inject('GET', '/api/litter');
    advance(10 * 60_000);
    await change(`sensor.${P}_cat_weight`, '4.5');
    advance(60_000);
    await change(`sensor.${P}_excretion_times_day`, '3.0'); // 0 → 3 de uma vez (como na caixa real)
    advance(20_000);
    await change(`sensor.${P}_excretion_times_day`, '4.0'); // mesmo aviso repetido logo depois
    let b = (await ctx.inject('GET', `/api/litter/${P}`)).json;
    expect(b.recent).toHaveLength(1);
    expect(b.week.at(-1).count).toBe(1); // não usa o contador da caixa (que diz 4)
    expect(b.cats.find((c: any) => c.weightKg === 4.5).todayVisits).toBe(1);
    // Duplicadas gravadas pela versão anterior: mesmo segundo, peso e duração
    const at = new Date(clock);
    for (let i = 0; i < 3; i++) await (ctx.app as any).db.litterVisit.create({ data: { boxId: P, at, weightKg: 3.7, durationS: 112 } });
    expect(await ctx.app.services.litter.removeDuplicates()).toBe(2);
    b = (await ctx.inject('GET', `/api/litter/${P}`)).json;
    expect(b.recent).toHaveLength(2);
  });

  it('tempo na caixa = do início da visita até a limpeza automática, menos a espera configurada', async () => {
    await withBox();
    await change(`number.${P}_delay_clean_time`, '120'); // espera de 2 min antes de limpar
    advance(10 * 60_000);
    await change(`sensor.${P}_cat_weight`, '4.6'); // gato sobe na caixa
    advance(3 * 60_000); // fica 3 min
    await change(`sensor.${P}_excretion_times_day`, '1.0');
    advance(2_000);
    await change(`sensor.${P}_excretion_duration`, '35'); // a caixa informa um número que não bate
    advance(120_000 - 2_000); // espera de 2 min
    await change(`sensor.${P}_status`, 'clean'); // limpeza automática começou
    await change(`sensor.${P}_status`, 'standby');
    let box = (await ctx.inject('GET', `/api/litter/${P}`)).json;
    expect(box.lastVisit.durationS).toBe(180);

    // limpeza pedida à mão não serve de medida
    advance(10 * 60_000);
    await change(`sensor.${P}_cat_weight`, '5.0');
    advance(60_000);
    await change(`sensor.${P}_excretion_times_day`, '2.0');
    advance(2_000);
    await change(`sensor.${P}_excretion_duration`, '50');
    await ctx.inject('POST', `/api/litter/${P}/clean`);
    advance(5_000);
    await change(`sensor.${P}_status`, 'clean');
    box = (await ctx.inject('GET', `/api/litter/${P}`)).json;
    expect(box.lastVisit.durationS).toBe(50);
  });

  it('foto do rosto de cada gato: envia, aparece no gato, entrega e remove', async () => {
    await withBox();
    const cat = (await ctx.inject('GET', '/api/litter')).json[0].cats[0];
    expect(cat.photo).toBeNull();
    const b = '----luna';
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3000, 7)]);
    const up = (id: string, buf: Buffer) =>
      ctx.app.inject({
        method: 'POST',
        url: `/api/litter/cats/${id}/photo`,
        payload: Buffer.concat([Buffer.from(`--${b}\r\ncontent-disposition: form-data; name="photo"; filename="f.jpg"\r\ncontent-type: image/jpeg\r\n\r\n`), buf, Buffer.from(`\r\n--${b}--\r\n`)]),
        headers: { cookie: ctx.cookies, 'x-csrf-token': ctx.csrf, 'content-type': `multipart/form-data; boundary=${b}` },
      });
    const r = await up(cat.id, jpeg);
    expect(r.statusCode).toBe(200);
    expect(typeof r.json()[0].cats[0].photo).toBe('number');
    const img = await ctx.app.inject({ method: 'GET', url: `/api/litter/cats/${cat.id}/photo`, headers: { cookie: ctx.cookies } });
    expect(img.rawPayload.length).toBe(3004);
    expect((await up(cat.id, Buffer.alloc(3000, 1))).statusCode).toBe(400);
    expect((await up('naoexiste123', jpeg)).statusCode).toBe(404);
    expect((await ctx.inject('DELETE', `/api/litter/cats/${cat.id}/photo`)).json[0].cats[0].photo).toBeNull();
  });
});

