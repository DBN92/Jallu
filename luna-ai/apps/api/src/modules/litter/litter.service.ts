import { EventEmitter } from 'node:events';
import type { LitterBoxDto, LitterCatDto, LitterVisitDto } from '@luna/shared';
import type { Db } from '../../lib/db';
import { AppError, badRequest, forbidden, notFound } from '../../lib/errors';
import type { HomeAssistantRestClient } from '../../integrations/home-assistant/rest-client';
import type { HaState, HaStateChangedEvent } from '../../integrations/home-assistant/types';
import type { ActionLogService } from '../devices/action-log.service';
import type { Actor } from '../devices/devices.service';

/**
 * Caixa de areia automática (Smart Life/Tuya “cat litter box”, categoria msp no Home Assistant).
 * Entidades usadas (sufixos criados pela integração Tuya):
 *   sensor …_cat_weight · sensor …_excretion_times_day · sensor …_excretion_duration · sensor …_status
 *   button …_manual_clean · switch …_auto_clean · number …_delay_clean_time
 * O botão “restaurar padrões de fábrica” existe na integração, mas a Luna não usa de propósito.
 *
 * O Home Assistant só guarda o ÚLTIMO peso: a Luna registra cada visita quando o contador do dia
 * sobe (o peso pode repetir sem gerar evento) e reconhece o gato pelo peso.
 */

const SUFFIX = {
  weight: 'cat_weight',
  times: 'excretion_times_day',
  duration: 'excretion_duration',
  status: 'status',
  clean: 'manual_clean',
  auto: 'auto_clean',
  delay: 'delay_clean_time',
} as const;

const STATUS_LABEL: Record<string, string> = {
  standby: 'Pronta',
  clean: 'Limpando',
  empty: 'Esvaziando',
  level: 'Nivelando a areia',
  sleep: 'Dormindo',
  uv: 'Higienizando',
};

/** Diferença de peso aceita para ser o mesmo gato (kg). */
const SAME_CAT_KG = 0.35;
/** Até quanto longe ainda “provavelmente” é o gato mais próximo (kg). */
const MAYBE_CAT_KG = 0.8;
const CAT_COUNT = 6;

/**
 * O contador “vezes no dia” mudou para uma visita nova? Quando sobe; e quando volta a um número
 * menor que não é zero — virou o dia e a caixa não mandou o zero (ex.: 8 de ontem → 1), o que
 * perdia a 1ª visita da madrugada.
 */
const isVisit = (before: number | null, after: number | null) => before !== null && after !== null && after !== before && after > 0;

export type Point = { t: number; v: number | null };

const num = (s: HaState | undefined) => {
  if (!s) return null;
  const v = Number(s.state);
  return Number.isFinite(v) ? v : null;
};

export class LitterService extends EventEmitter {
  private states = new Map<string, HaState>();
  private lastCount = new Map<string, number>();
  private boxes: string[] = [];
  private lastRefresh = 0;
  private timer: NodeJS.Timeout | null = null;
  private alerted = new Map<string, string>(); // gato → dia do último aviso
  /** Quando o peso mudou por último (o gato subiu na caixa): início provável da visita */
  private weighedAt = new Map<string, number>();
  /** Início de cada visita registrada (id → hora), até a limpeza automática fechar a conta */
  private visitStart = new Map<string, { boxId: string; at: number }>();
  /** Limpeza pedida à mão (Luna) por último: essa não serve para medir a visita */
  private manualAt = new Map<string, number>();

  constructor(
    private readonly db: Db,
    private readonly ha: HomeAssistantRestClient,
    private readonly logs: ActionLogService,
    private readonly timezone: string,
    /** Relógio (os testes trocam para simular o tempo passando) */
    public now: () => Date = () => new Date(),
  ) {
    super();
  }

  // ---------------- Descoberta ----------------

  /** Encontra as caixas: cada sensor “…_cat_weight” é uma caixa (prefixo = o resto do nome). */
  async refresh(force = false) {
    if (!force && Date.now() - this.lastRefresh < 3000 && this.lastRefresh) return;
    const all = await this.ha.getStates();
    this.states = new Map(all.map((s) => [s.entity_id, s]));
    this.boxes = all
      .filter((s) => s.entity_id.startsWith('sensor.') && s.entity_id.endsWith(`_${SUFFIX.weight}`))
      .map((s) => s.entity_id.slice('sensor.'.length, -SUFFIX.weight.length - 1))
      .filter((p) => this.states.has(`sensor.${p}_${SUFFIX.times}`) || this.states.has(`button.${p}_${SUFFIX.clean}`))
      .sort();
    this.lastRefresh = Date.now();
  }

  /**
   * Entidade da caixa. O Home Assistant às vezes recria entidades com outro nome depois de uma
   * atualização ou de readicionar a Tuya (ex.: “…_manual_clean_2”), deixando a antiga “indisponível”:
   * aí usa a variante que está funcionando. Para o botão de limpar, aceita também outro nome com
   * “clean”/“limp” — nunca o de restaurar padrões de fábrica.
   */
  private entity(prefix: string, domain: string, key: keyof typeof SUFFIX) {
    const id = `${domain}.${prefix}_${SUFFIX[key]}`;
    const ok = (e: string) => {
      const st = this.states.get(e);
      return !!st && st.state !== 'unavailable';
    };
    if (ok(id)) return { id, state: this.states.get(id) };
    const all = [...this.states.keys()];
    const numbered = all.filter((e) => new RegExp(`^${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}_\\d+$`).test(e) && ok(e)).sort();
    if (numbered.length) return { id: numbered[0]!, state: this.states.get(numbered[0]!) };
    if (key === 'clean') {
      const other = all
        .filter((e) => e.startsWith(`button.${prefix}_`) && ok(e))
        .filter((e) => {
          const name = `${e} ${String(this.states.get(e)?.attributes.friendly_name ?? '')}`.toLowerCase();
          return /clean|limp/.test(name) && !/factory|reset|restor|padr|fabric/.test(name);
        })
        .sort((a, b) => Number(b.includes('manual')) - Number(a.includes('manual')));
      if (other.length) return { id: other[0]!, state: this.states.get(other[0]!) };
    }
    return { id, state: this.states.get(id) };
  }

  /** Todas as entidades das caixas: ficam fora da lista de aparelhos (a caixa tem cartão próprio). */
  async entityIds(): Promise<Set<string>> {
    await this.refresh().catch(() => undefined);
    const out = new Set<string>();
    for (const p of this.boxes) for (const id of this.states.keys()) if (id.split('.')[1]!.startsWith(`${p}_`)) out.add(id);
    return out;
  }

  // ---------------- Gatos e visitas ----------------

  private async cats() {
    let cats = await this.db.litterCat.findMany({ orderBy: { slot: 'asc' } });
    if (cats.length < CAT_COUNT) {
      for (let slot = 1; slot <= CAT_COUNT; slot++) {
        if (!cats.some((c) => c.slot === slot)) await this.db.litterCat.create({ data: { slot, name: `Gato ${slot}` } });
      }
      cats = await this.db.litterCat.findMany({ orderBy: { slot: 'asc' } });
    }
    return cats;
  }

  /** Versão da foto de cada gato (definido pelo app ao montar os serviços) */
  catPhoto: (catId: string) => number | null = () => null;

  /** O gato existe? (para a foto) */
  async hasCat(catId: string) {
    return (await this.cats()).some((c) => c.id === catId);
  }

  /** Nomes dos gatos cadastrados na caixa de areia */
  async catNames(): Promise<string[]> {
    return (await this.cats()).map((c) => c.name);
  }

  /** Reconhece o gato pelo peso; gatos ainda sem peso “aprendem” com a primeira visita diferente. */
  private async identify(weight: number | null): Promise<string | null> {
    if (weight === null || weight < 0.5) return null;
    const cats = await this.cats();
    const known = cats.filter((c) => c.weightKg !== null).sort((a, b) => Math.abs(a.weightKg! - weight) - Math.abs(b.weightKg! - weight));
    const near = known[0];
    if (near && Math.abs(near.weightKg! - weight) <= SAME_CAT_KG) {
      // Ajusta o peso de referência aos poucos (o gato engorda/emagrece), a não ser que o usuário tenha digitado
      if (!near.weightSet) await this.db.litterCat.update({ where: { id: near.id }, data: { weightKg: Math.round((near.weightKg! * 0.8 + weight * 0.2) * 100) / 100 } });
      return near.id;
    }
    const free = cats.find((c) => c.weightKg === null);
    if (free) {
      await this.db.litterCat.update({ where: { id: free.id }, data: { weightKg: Math.round(weight * 100) / 100 } });
      return free.id;
    }
    return near && Math.abs(near.weightKg! - weight) <= MAYBE_CAT_KG ? near.id : null;
  }

  /** Mudanças em tempo real do Home Assistant: registra visitas e avisa as telas. */
  async handleStateChanged(evt: HaStateChangedEvent) {
    if (!this.boxes.length) await this.refresh().catch(() => undefined);
    const prefix = this.boxes.find((p) => evt.entity_id.split('.')[1]?.startsWith(`${p}_`));
    if (!prefix) return;
    if (evt.new_state) this.states.set(evt.entity_id, evt.new_state);
    const objectId = evt.entity_id.split('.')[1]!;
    const key = objectId.slice(prefix.length + 1);
    if (key === SUFFIX.weight) this.weighedAt.set(prefix, this.now().getTime());
    if (key === SUFFIX.status && evt.new_state?.state === 'clean' && evt.old_state?.state !== 'clean') await this.cleanStarted(prefix);
    if (key === SUFFIX.times) {
      // Último número conhecido: “indisponível” no meio (nuvem/HA reconectando) não apaga a referência
      const before = num(evt.old_state ?? undefined) ?? this.lastCount.get(prefix) ?? null;
      const after = num(evt.new_state ?? undefined);
      if (after !== null) this.lastCount.set(prefix, after);
      if (isVisit(before, after)) {
        const weight = num(this.entity(prefix, 'sensor', 'weight').state);
        const duration = num(this.entity(prefix, 'sensor', 'duration').state);
        const durationS = duration === null ? null : Math.round(duration);
        // UMA visita por aviso, mesmo se o contador pular (ex.: 3 → 6): só há um peso e uma
        // duração, ou seja, um gato. Contar o pulo inteiro duplicava a visita.
        // E o mesmo aviso repetido logo em seguida (mesmo peso e duração) não conta de novo.
        const last = await this.db.litterVisit.findFirst({ where: { boxId: prefix }, orderBy: { at: 'desc' } });
        const repeated = last && this.now().getTime() - last.at.getTime() < 90_000 && last.weightKg === weight && last.durationS === durationS;
        if (!repeated) {
          const v = await this.db.litterVisit.create({ data: { boxId: prefix, at: this.now(), weightKg: weight, durationS, catId: await this.identify(weight) } });
          // Início: quando o gato foi pesado (até 15 min antes), senão agora
          const w = this.weighedAt.get(prefix);
          const nowMs = this.now().getTime();
          this.visitStart.set(v.id, { boxId: prefix, at: w && nowMs - w < 15 * 60_000 ? w : nowMs });
        }
      }
    } else if (key === SUFFIX.weight || key === SUFFIX.duration) {
      // O peso/duração podem chegar logo DEPOIS do contador (atraso da nuvem): até 8 s, pertencem à
      // visita recém-registrada. Depois disso são do PRÓXIMO gato (com 6 gatos, um pode entrar logo em
      // seguida) e só ficam guardados para quando o contador subir de novo.
      const last = await this.db.litterVisit.findFirst({ where: { boxId: prefix }, orderBy: { at: 'desc' } });
      if (last && this.now().getTime() - last.at.getTime() < 8_000) {
        const v = num(evt.new_state ?? undefined);
        if (key === SUFFIX.weight && v !== null && v !== last.weightKg) {
          await this.db.litterVisit.update({ where: { id: last.id }, data: { weightKg: v, catId: await this.identify(v) } });
        } else if (key === SUFFIX.duration && v !== null) {
          await this.db.litterVisit.update({ where: { id: last.id }, data: { durationS: Math.round(v) } });
        }
      }
    }
    this.emit('update', prefix);
  }

  /** Espera antes da limpeza automática, em segundos (nuvem Tuya ou o número do Home Assistant) */
  private async delaySeconds(prefix: string) {
    const cloud = await this.cloudAutoState().catch(() => null);
    return cloud?.delaySeconds ?? num(this.entity(prefix, 'number', 'delay').state) ?? 0;
  }

  /**
   * A limpeza automática começou: o gato saiu “espera” segundos antes. Tempo na caixa =
   * (início da limpeza − espera) − início da visita. Vale só para a última visita ainda sem essa
   * conta, de até 40 min antes, e não para limpeza pedida à mão.
   */
  private async cleanStarted(prefix: string) {
    const nowMs = this.now().getTime();
    const manual = this.manualAt.get(prefix);
    if (manual && nowMs - manual < 3 * 60_000) return;
    const open = [...this.visitStart.entries()].filter(([, v]) => v.boxId === prefix && nowMs - v.at < 40 * 60_000).sort((a, b) => b[1].at - a[1].at);
    for (const [id, v] of this.visitStart) if (v.boxId === prefix) this.visitStart.delete(id); // a limpeza fecha todas
    const last = open[0];
    if (!last) return;
    const delay = await this.delaySeconds(prefix);
    const seconds = Math.round((nowMs - delay * 1000 - last[1].at) / 1000);
    console.warn(`[caixa de areia] limpeza automática começou: visita de ${seconds}s (espera ${delay}s)`);
    // Conta que não faz sentido (relógio, espera mudada no meio): fica a duração que a caixa informou
    if (seconds < 5 || seconds > 30 * 60) return;
    await this.db.litterVisit.update({ where: { id: last[0] }, data: { durationS: seconds } }).catch(() => undefined);
  }

  // ---------------- Leitura ----------------

  private day(d: Date) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: this.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  }

  async list(): Promise<LitterBoxDto[]> {
    await this.refresh();
    const out: LitterBoxDto[] = [];
    for (const p of this.boxes) out.push(await this.dto(p));
    return out;
  }

  async get(prefix: string): Promise<LitterBoxDto> {
    await this.refresh();
    if (!this.boxes.includes(prefix)) throw notFound('Caixa de areia não encontrada no Home Assistant.');
    return this.dto(prefix);
  }

  private visitDto(v: { id: string; at: Date; weightKg: number | null; durationS: number | null; catId: string | null }, names: Map<string, string>): LitterVisitDto {
    return { id: v.id, at: v.at.toISOString(), weightKg: v.weightKg, durationS: v.durationS, catId: v.catId, catName: v.catId ? (names.get(v.catId) ?? null) : null };
  }

  private async dto(p: string): Promise<LitterBoxDto> {
    const weight = this.entity(p, 'sensor', 'weight');
    const status = this.entity(p, 'sensor', 'status').state?.state ?? 'unknown';
    const auto = this.entity(p, 'switch', 'auto');
    const delay = this.entity(p, 'number', 'delay');
    const cloudAuto = await this.cloudAutoState();
    const clean = this.entity(p, 'button', 'clean');
    const times = this.entity(p, 'sensor', 'times');
    const available = !!weight.state && weight.state.state !== 'unavailable';
    const pref = await this.db.litterBoxPref.findUnique({ where: { id: p } });

    const cats = await this.cats();
    const names = new Map(cats.map((c) => [c.id, c.name]));
    const now = this.now();
    const since = new Date(now.getTime() - 8 * 86_400_000);
    const visits = await this.db.litterVisit.findMany({ where: { boxId: p, at: { gte: since } }, orderBy: { at: 'desc' } });
    const first = await this.db.litterVisit.findFirst({ where: { boxId: p }, orderBy: { at: 'asc' } });
    const today = this.day(now);
    const week: { date: string; count: number }[] = [];
    for (let i = 6; i >= 0; i--) {
      const date = this.day(new Date(now.getTime() - i * 86_400_000));
      week.push({ date, count: visits.filter((v) => this.day(v.at) === date).length });
    }
    // O contador da própria caixa pula (ex.: 3 → 6 numa visita só): os números da tela usam as
    // visitas que a Luna registrou, as mesmas da lista por gato, para baterem entre si.
    const sensorToday = num(times.state);

    const historyAge = first ? now.getTime() - first.at.getTime() : 0;
    const catDtos: LitterCatDto[] = [];
    for (const c of cats) {
      const mine = visits.filter((v) => v.catId === c.id);
      const last = mine[0]?.at ?? (await this.db.litterVisit.findFirst({ where: { catId: c.id }, orderBy: { at: 'desc' } }))?.at ?? null;
      let alert: string | null = null;
      // Só avisa de gatos já conhecidos e quando a Luna já registra há mais de 24 h
      if (c.weightKg !== null && historyAge > 86_400_000 && (!last || now.getTime() - last.getTime() > 86_400_000)) {
        alert = `${c.name} não usa a caixa há mais de 24 h.`;
      }
      catDtos.push({ id: c.id, slot: c.slot, name: c.name, photo: this.catPhoto(c.id), weightKg: c.weightKg, weightSet: c.weightSet, todayVisits: mine.filter((v) => this.day(v.at) === today).length, lastVisitAt: last?.toISOString() ?? null, alert });
    }

    const statusLabel = !available ? 'Indisponível' : (STATUS_LABEL[status] ?? 'Disponível');
    const haName = String(weight.state?.attributes.friendly_name ?? '').replace(/\s*cat weight\s*$/i, '').trim();
    return {
      id: p,
      name: this.boxes.length === 1 ? 'Caixa de areia' : haName || 'Caixa de areia',
      available,
      status,
      statusLabel,
      // com a nuvem: os valores de verdade da caixa (os do HA são de comandos que ela não usa)
      autoClean: cloudAuto ? cloudAuto.on : auto.state && auto.state.state !== 'unavailable' ? auto.state.state === 'on' : null,
      delaySeconds: cloudAuto ? cloudAuto.delaySeconds : num(delay.state),
      delayMax: cloudAuto ? cloudAuto.delayMax : delay.state ? Number(delay.state.attributes.max ?? 600) : null,
      canClean: !!clean.state && clean.state.state !== 'unavailable',
      todayCount: sensorToday,
      lastVisit: visits[0] ? this.visitDto(visits[0], names) : null,
      week,
      historySince: first?.at.toISOString() ?? null,
      recent: visits.slice(0, 10).map((v) => this.visitDto(v, names)),
      cats: catDtos,
      voiceAllowed: pref?.voiceAllowed ?? false,
      cleanManual: now.getTime() - (this.manualAt.get(p) ?? 0) < 20 * 60_000,
    };
  }

  // ---------------- Comandos ----------------

  private guard(prefix: string, actor: Actor, voiceAllowed: boolean) {
    if (!this.boxes.includes(prefix)) throw notFound('Caixa de areia não encontrada no Home Assistant.');
    if ((actor.source.startsWith('ai:') || actor.source === 'voice') && !voiceAllowed) {
      throw forbidden('A caixa de areia não está autorizada para comandos de voz. Autorize na tela da caixa, em “Luna pode controlar pela voz”.');
    }
  }

  /**
   * Caixa pela nuvem Tuya (o mesmo caminho do app Smart Life). Neste modelo os comandos que o Home
   * Assistant usa (manual_clean, auto_clean) vêm marcados pelo fabricante como “não usados”: a caixa
   * aceita e ignora. Pela nuvem a Luna usa os comandos de verdade do aparelho; se falhar, tenta o HA.
   */
  cloud: LitterCloud | null = null;
  private cloudAuto: { at: number; v: { on: boolean; delaySeconds: number | null; delayMax: number } | null } | null = null;

  /** A caixa mudou pela nuvem (ex.: automática religada): esquece o valor guardado e avisa as telas */
  cloudChanged() {
    this.cloudAuto = null;
    for (const p of this.boxes) this.emit('update', p);
  }

  /** Limpeza automática lida da nuvem (guardada 30 s) */
  private async cloudAutoState() {
    if (!this.cloud) return null;
    if (this.cloudAuto && Date.now() - this.cloudAuto.at < 30_000) return this.cloudAuto.v;
    const v = await this.cloud.autoState().catch(() => null);
    this.cloudAuto = { at: Date.now(), v };
    return v;
  }

  async clean(prefix: string, actor: Actor): Promise<LitterBoxDto> {
    await this.refresh(true);
    this.manualAt.set(prefix, this.now().getTime());
    const pref = await this.db.litterBoxPref.findUnique({ where: { id: prefix } });
    this.guard(prefix, actor, pref?.voiceAllowed ?? false);
    if (this.cloud) {
      try {
        const how = await this.cloud.clean();
        await this.logs.log({ userId: actor.userId, source: actor.source, tool: 'litter_clean', target: prefix, args: {}, success: true, detail: `limpeza manual pela nuvem Tuya (${how})` });
        console.warn(`[caixa de areia] limpeza pedida (${actor.source}) pela nuvem Tuya: ${how}`);
        this.emit('update', prefix);
        return this.dto(prefix);
      } catch (err) {
        console.warn(`[caixa de areia] nuvem Tuya falhou (${(err as Error).message}); tentando o botão do Home Assistant`);
      }
    }
    const b = this.entity(prefix, 'button', 'clean');
    if (!b.state || b.state.state === 'unavailable') throw new AppError(409, 'A caixa de areia está indisponível agora.', 'device_unavailable');
    try {
      await this.ha.callService('button', 'press', { entity_id: b.id });
      await this.logs.log({ userId: actor.userId, source: actor.source, tool: 'litter_clean', target: b.id, args: {}, success: true, detail: 'limpeza manual' });
      console.warn(`[caixa de areia] limpeza pedida (${actor.source}) pelo botão ${b.id}`);
    } catch (err) {
      await this.logs.log({ userId: actor.userId, source: actor.source, tool: 'litter_clean', target: b.id, args: {}, success: false, detail: (err as Error).message });
      throw err;
    }
    this.emit('update', prefix);
    return this.dto(prefix);
  }

  async setAuto(prefix: string, on: boolean, delaySeconds: number | undefined, actor: Actor): Promise<LitterBoxDto> {
    await this.refresh(true);
    const pref = await this.db.litterBoxPref.findUnique({ where: { id: prefix } });
    this.guard(prefix, actor, pref?.voiceAllowed ?? false);
    if (this.cloud) {
      try {
        const how = await this.cloud.setAuto(on, delaySeconds);
        this.cloudAuto = null;
        await this.logs.log({ userId: actor.userId, source: actor.source, tool: 'litter_auto', target: prefix, args: { on, delaySeconds }, success: true, detail: `${on ? 'limpeza automática ligada' : 'limpeza automática desligada'} pela nuvem Tuya (${how})` });
        console.warn(`[caixa de areia] limpeza automática ${on ? 'ligada' : 'desligada'} pela nuvem Tuya: ${how}`);
        this.emit('update', prefix);
        return this.dto(prefix);
      } catch (err) {
        console.warn(`[caixa de areia] nuvem Tuya falhou na limpeza automática (${(err as Error).message}); tentando o Home Assistant`);
      }
    }
    const sw = this.entity(prefix, 'switch', 'auto');
    if (!sw.state) throw badRequest('Esta caixa não tem limpeza automática no Home Assistant.');
    const delay = this.entity(prefix, 'number', 'delay');
    if (delaySeconds !== undefined) {
      if (!delay.state) throw badRequest('Esta caixa não permite ajustar a espera antes de limpar.');
      const min = Number(delay.state.attributes.min ?? 1);
      const max = Number(delay.state.attributes.max ?? 600);
      const value = Math.max(min, Math.min(max, Math.round(delaySeconds)));
      await this.ha.callService('number', 'set_value', { entity_id: delay.id, value });
      this.states.set(delay.id, { ...delay.state, state: String(value) });
    }
    await this.ha.callService('switch', on ? 'turn_on' : 'turn_off', { entity_id: sw.id });
    this.states.set(sw.id, { ...sw.state, state: on ? 'on' : 'off' });
    await this.logs.log({ userId: actor.userId, source: actor.source, tool: 'litter_auto', target: sw.id, args: { on, delaySeconds }, success: true, detail: on ? 'limpeza automática ligada' : 'limpeza automática desligada' });
    this.emit('update', prefix);
    return this.dto(prefix);
  }

  async setVoice(prefix: string, allowed: boolean) {
    await this.refresh();
    if (!this.boxes.includes(prefix)) throw notFound('Caixa de areia não encontrada no Home Assistant.');
    await this.db.litterBoxPref.upsert({ where: { id: prefix }, create: { id: prefix, voiceAllowed: allowed }, update: { voiceAllowed: allowed } });
    return this.dto(prefix);
  }

  async updateCat(id: string, patch: { name?: string; weightKg?: number | null }) {
    const cat = await this.db.litterCat.findUnique({ where: { id } });
    if (!cat) throw notFound('Gato não encontrado.');
    await this.db.litterCat.update({
      where: { id },
      data: {
        name: patch.name ?? undefined,
        ...(patch.weightKg === undefined ? {} : patch.weightKg === null ? { weightKg: null, weightSet: false } : { weightKg: patch.weightKg, weightSet: true }),
      },
    });
    this.emit('update', null);
    return this.list();
  }

  /** Frase para a voz: “Hoje a caixa foi usada 9 vezes. Última visita às 13:02, Gato 1.” */
  async statusText(): Promise<string> {
    const boxes = await this.list();
    if (!boxes.length) return 'Não encontrei a caixa de areia no Home Assistant.';
    const b = boxes[0]!;
    const n = b.week[6]!.count;
    const parts = [`Hoje a caixa de areia foi usada ${n === 0 ? 'nenhuma vez' : n === 1 ? '1 vez' : `${n} vezes`}.`];
    if (b.lastVisit) {
      const hora = new Intl.DateTimeFormat('pt-BR', { timeZone: this.timezone, hour: '2-digit', minute: '2-digit' }).format(new Date(b.lastVisit.at));
      parts.push(`Última visita às ${hora}${b.lastVisit.catName ? `, ${b.lastVisit.catName}` : ''}.`);
    }
    if (b.autoClean === false) parts.push('A limpeza automática está desligada.');
    const alerts = b.cats.map((c) => c.alert).filter(Boolean);
    if (alerts.length) parts.push(alerts.join(' '));
    return parts.join(' ');
  }

  // ---------------- Visitas perdidas (histórico do Home Assistant) ----------------

  /**
   * Grava as visitas que a Luna perdeu (Luna reiniciando, conexão caída, versão antiga que não
   * entendia a virada do dia). Lê o histórico do Home Assistant (contador, peso e duração) e, se a
   * nuvem Tuya estiver ligada, o registro da própria caixa (o mesmo do Diário do Smart Life) — que
   * tem a visita mesmo quando o HA não recebeu. Não duplica: pula quando já há visita a até 2 min.
   */
  async recoverFromHistory(hours = 72, log = false): Promise<number> {
    if (!this.boxes.length) await this.refresh().catch(() => undefined);
    let added = 0;
    const end = this.now();
    const start = new Date(end.getTime() - hours * 3_600_000);
    for (const prefix of this.boxes) {
      const notes: string[] = [];
      try {
        const ids = { times: this.entity(prefix, 'sensor', 'times').id, weight: this.entity(prefix, 'sensor', 'weight').id, duration: this.entity(prefix, 'sensor', 'duration').id };
        const path = `/api/history/period/${encodeURIComponent(start.toISOString())}?end_time=${encodeURIComponent(end.toISOString())}&filter_entity_id=${[ids.times, ids.weight, ids.duration].join(',')}&no_attributes&significant_changes_only=0`;
        const res = await this.ha.raw(path, { timeoutMs: 20_000 });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const lists = ((await res.json().catch(() => [])) as { entity_id?: string; state: string; last_changed: string }[][]) ?? [];
        const series = (id: string): Point[] => {
          const l = lists.find((x) => x[0]?.entity_id === id) ?? [];
          return l.map((x) => ({ t: Date.parse(x.last_changed), v: x.state !== '' && Number.isFinite(Number(x.state)) ? Number(x.state) : null }));
        };
        const r = await this.insertFromSeries(prefix, start, series(ids.times), series(ids.weight), series(ids.duration));
        notes.push(`Home Assistant: ${r.events} visita(s) no contador, ${r.added} nova(s)`);
        added += r.added;
      } catch (e) {
        notes.push(`Home Assistant: não li o histórico (${(e as Error).message})`);
      }
      if (this.cloud?.reportLogs) {
        try {
          const l = await this.cloud.reportLogs(start.getTime(), end.getTime());
          const r = await this.insertFromSeries(prefix, start, l.times, l.weight, l.duration);
          notes.push(`nuvem Tuya: ${r.events} visita(s) no registro, ${r.added} nova(s)`);
          added += r.added;
        } catch (e) {
          notes.push(`nuvem Tuya: não li o registro (${(e as Error).message})`);
        }
      }
      if (log) console.warn(`[caixa de areia] visitas perdidas (últimas ${hours} h): ${notes.join('; ')}`);
    }
    if (added) this.emit('update', null);
    return added;
  }

  /** Percorre o contador do dia e grava as visitas que ainda não existem. */
  private async insertFromSeries(prefix: string, start: Date, timesIn: Point[], weightsIn: Point[], durationsIn: Point[]) {
    const clean = (l: Point[]) => l.filter((x) => Number.isFinite(x.t)).sort((a, b) => a.t - b.t);
    const times = clean(timesIn);
    const weights = clean(weightsIn).filter((x) => x.v !== null);
    const durations = clean(durationsIn).filter((x) => x.v !== null);
    const known = await this.db.litterVisit.findMany({ where: { boxId: prefix, at: { gte: new Date(start.getTime() - 86_400_000) } }, orderBy: { at: 'asc' } });
    let events = 0;
    let added = 0;
    let prev: number | null = null;
    let lastAdded: { t: number; w: number | null; d: number | null } | null = null;
    for (const { t, v: after } of times) {
      if (after === null) continue; // indisponível: mantém o último número conhecido
      const before = prev;
      prev = after;
      if (!isVisit(before, after)) continue;
      events++;
      if (known.some((k) => Math.abs(k.at.getTime() - t) < 2 * 60_000)) continue;
      // Peso: o último até 8 s depois do contador. Duração: a que mudou logo depois (até 1 min), senão a última
      const w = [...weights].reverse().find((x) => x.t <= t + 8_000)?.v ?? null;
      const dAfter = durations.find((x) => x.t > t - 5_000 && x.t <= t + 60_000);
      const d = dAfter?.v ?? [...durations].reverse().find((x) => x.t <= t)?.v ?? null;
      const durationS = d === null ? null : Math.round(d);
      if (lastAdded && t - lastAdded.t < 90_000 && lastAdded.w === w && lastAdded.d === durationS) continue;
      lastAdded = { t, w, d: durationS };
      const v = await this.db.litterVisit.create({ data: { boxId: prefix, at: new Date(t), weightKg: w, durationS, catId: await this.identify(w) } });
      known.push(v);
      console.warn(`[caixa de areia] visita recuperada: ${new Date(t).toISOString()} ${w ?? '?'} kg ${durationS ?? '?'} s`);
      added++;
    }
    return { events, added };
  }

  // ---------------- Avisos periódicos ----------------

  /**
   * Apaga visitas duplicadas gravadas pela versão anterior (mesmo segundo, peso e duração —
   * vinham de pulos do contador). Mantém a primeira de cada grupo. Devolve quantas apagou.
   */
  async removeDuplicates(): Promise<number> {
    const all = await this.db.litterVisit.findMany({ orderBy: { at: 'asc' } });
    const seen = new Set<string>();
    const dup: string[] = [];
    for (const v of all) {
      const key = `${v.boxId}|${Math.floor(v.at.getTime() / 1000)}|${v.weightKg}|${v.durationS}`;
      if (seen.has(key)) dup.push(v.id);
      else seen.add(key);
    }
    if (dup.length) {
      await this.db.litterVisit.deleteMany({ where: { id: { in: dup } } });
      this.emit('update', null);
    }
    return dup.length;
  }

  start() {
    void this.removeDuplicates().catch(() => undefined);
    if (this.timer) return;
    let first = true;
    const tick = async () => {
      await this.recoverFromHistory(72, first).catch(() => undefined);
      first = false;
      try {
        for (const b of await this.list()) {
          for (const c of b.cats) {
            if (!c.alert || this.alerted.get(c.id) === this.day(this.now())) continue;
            this.alerted.set(c.id, this.day(this.now()));
            this.emit('alert', `🐾 ${c.alert}`);
          }
        }
      } catch {
        /* Home Assistant fora do ar: tenta de novo depois */
      }
    };
    this.timer = setInterval(() => void tick(), 30 * 60_000);
    this.timer.unref();
    setTimeout(() => void tick(), 60_000).unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

/** Comandos da caixa pela nuvem Tuya (montado no app com a chave da nuvem) */
export interface LitterCloud {
  clean(): Promise<string>;
  setAuto(on: boolean, delaySeconds?: number): Promise<string>;
  autoState(): Promise<{ on: boolean; delaySeconds: number | null; delayMax: number } | null>;
  /** Registro da caixa na nuvem (contador do dia, peso em kg, duração em s), em ms */
  reportLogs?(startMs: number, endMs: number): Promise<{ times: Point[]; weight: Point[]; duration: Point[] }>;
}
