import { ServiceUnavailableError } from '../../lib/errors';

/** Momento da medida (diabetes gestacional) */
export type GluMoment = 'jejum' | 'cafe' | 'almoco' | 'jantar' | 'dormir' | 'outro';
export const GLU_MOMENTS: GluMoment[] = ['jejum', 'cafe', 'almoco', 'jantar', 'dormir', 'outro'];
/** Momentos com lembrete e com casa na tabela do dia */
export type GluMain = 'jejum' | 'cafe' | 'almoco' | 'jantar';
export const GLU_MAIN: GluMain[] = ['jejum', 'cafe', 'almoco', 'jantar'];

export interface Glucose {
  id: string;
  /** ISO */
  at: string;
  /** mg/dL */
  value: number;
  moment: GluMoment;
  note: string | null;
  /** Valor lido da foto do aparelho (e conferido) ou digitado */
  source: 'foto' | 'digitado';
  by: string | null;
}
export interface GluSettings {
  /** Metas em mg/dL (valores abaixo destes estão na meta) */
  fasting: number;
  after1h: number;
  after2h: number;
  /** Mede 1 ou 2 horas depois das refeições */
  afterHours: 1 | 2;
  /** Lembretes no app Luiza (só para a mamãe), se a medida ainda não foi registrada */
  reminders: Record<GluMain, { on: boolean; at: string }>;
  /** Avisar o papai quando um valor passar da meta */
  notifyPapai: boolean;
}
export const DEFAULT_GLU: GluSettings = {
  fasting: 95,
  after1h: 140,
  after2h: 120,
  afterHours: 1,
  reminders: { jejum: { on: true, at: '06:45' }, cafe: { on: true, at: '08:30' }, almoco: { on: true, at: '13:30' }, jantar: { on: true, at: '21:00' } },
  notifyPapai: false,
};

export interface GlucoseView extends Glucose {
  label: string;
  /** Meta do momento (null: sem meta, ex. antes de dormir) */
  limit: number | null;
  high: boolean;
}
export interface GluSlot {
  moment: GluMain;
  label: string;
  entry: GlucoseView | null;
  remindAt: string | null;
}
export interface GluStats {
  days: number;
  count: number;
  /** % das medidas com meta que ficaram dentro dela */
  inTargetPct: number | null;
  avgFasting: number | null;
  avgAfter: number | null;
  above: number;
  aboveText: string;
}
export interface GlucoseStatus {
  settings: GluSettings;
  today: GluSlot[];
  entries: GlucoseView[];
  week: GluStats;
}

export function mergeGlu(s: Partial<GluSettings> | undefined): GluSettings {
  return { ...DEFAULT_GLU, ...s, reminders: { ...DEFAULT_GLU.reminders, ...s?.reminders } };
}

export function momentLabel(m: GluMoment, afterHours: 1 | 2) {
  const a = `${afterHours}h após`;
  return { jejum: 'Jejum', cafe: `${a} café`, almoco: `${a} almoço`, jantar: `${a} jantar`, dormir: 'Antes de dormir', outro: 'Outro' }[m];
}
export function limitOf(m: GluMoment, s: GluSettings): number | null {
  if (m === 'jejum') return s.fasting;
  if (m === 'cafe' || m === 'almoco' || m === 'jantar') return s.afterHours === 1 ? s.after1h : s.after2h;
  return null;
}
/** Na meta é ABAIXO do limite: no limite ou acima conta como acima */
export function view(g: Glucose, s: GluSettings): GlucoseView {
  const limit = limitOf(g.moment, s);
  return { ...g, label: momentLabel(g.moment, s.afterHours), limit, high: limit != null && g.value >= limit };
}

const avg = (a: number[]) => (a.length ? Math.round(a.reduce((t, x) => t + x, 0) / a.length) : null);
const plural = (n: number, s: string, p = `${s}s`) => `${n} ${n === 1 ? s : p}`;

/** Números dos últimos N dias (lista já com a meta de cada medida) */
export function stats(list: GlucoseView[], days: number): GluStats {
  const target = list.filter((g) => g.limit != null);
  const above = target.filter((g) => g.high);
  const fast = above.filter((g) => g.moment === 'jejum').length;
  const after = above.length - fast;
  const parts = [after ? `${after} após refeição` : '', fast ? `${fast} em jejum` : ''].filter(Boolean);
  return {
    days,
    count: list.length,
    inTargetPct: target.length ? Math.round(((target.length - above.length) / target.length) * 100) : null,
    avgFasting: avg(list.filter((g) => g.moment === 'jejum').map((g) => g.value)),
    avgAfter: avg(list.filter((g) => g.moment === 'cafe' || g.moment === 'almoco' || g.moment === 'jantar').map((g) => g.value)),
    above: above.length,
    aboveText: above.length ? parts.join(', ') : 'nenhuma vez',
  };
}

/** Texto curto da medida para avisos e para a Luna: “148 mg/dL · 1h após almoço” */
export const gluText = (g: GlucoseView) => `${g.value} mg/dL · ${g.label.charAt(0).toLowerCase()}${g.label.slice(1)}`;
export { plural as gluPlural };

// ----- Leitura da foto do aparelho -----
type FetchLike = typeof fetch;
export interface GluReaderConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  fetch?: FetchLike;
}
const PROMPT = `Esta é a foto do visor de um medidor de glicose (glicosímetro) de uso doméstico.
Leia o número principal do visor (a glicemia) e responda SOMENTE com JSON:
{"valor": número em mg/dL, "unidade": "mg/dL" | "mmol/L" | null}
Ignore data, hora, memória e outros números pequenos. Se não conseguir ler com certeza, use null. Não invente números.`;

/** Valor da foto, já conferido: só números possíveis; mmol/L vira mg/dL */
export function cleanGlucose(raw: Record<string, unknown>): { value: number | null } {
  let v = typeof raw.valor === 'number' ? raw.valor : typeof raw.valor === 'string' ? Number(raw.valor.replace(',', '.')) : NaN;
  if (!Number.isFinite(v)) return { value: null };
  if (raw.unidade === 'mmol/L' || v < 35) v = v * 18;
  v = Math.round(v);
  return { value: v >= 20 && v <= 600 ? v : null };
}

/**
 * Lê a glicemia da foto do visor do aparelho com o modelo de visão da Groq. Sai só esta foto (do visor,
 * sem rosto nem nome), para a leitura; nada é guardado lá nem aqui. O app reduz a foto antes (≤1600 px).
 */
export async function readGlucose(jpeg: Buffer, cfg: GluReaderConfig) {
  if (!cfg.apiKey) throw new ServiceUnavailableError('groq', 'Leitura de foto indisponível: configure GROQ_API_KEY no servidor.');
  const res = await (cfg.fetch ?? fetch)(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({
      model: cfg.model,
      temperature: 0,
      max_tokens: 100,
      response_format: { type: 'json_object' },
      messages: [{ role: 'user', content: [{ type: 'text', text: PROMPT }, { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${jpeg.toString('base64')}` } }] }],
    }),
  }).catch(() => null);
  if (!res) throw new ServiceUnavailableError('groq', 'Sem conexão com a Groq para ler a foto. Digite o valor.');
  if (res.status === 401) throw new ServiceUnavailableError('groq', 'Chave da Groq inválida.');
  if (res.status === 429) throw new ServiceUnavailableError('groq', 'Limite da Groq atingido agora; tente de novo em um minuto ou digite o valor.');
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    if (/model/i.test(t)) throw new ServiceUnavailableError('groq', `O modelo de visão ${cfg.model} não está disponível na Groq. Troque GROQ_VISION_MODEL no .env.`);
    throw new ServiceUnavailableError('groq', 'A Groq não conseguiu ler esta foto. Digite o valor.');
  }
  const data = (await res.json().catch(() => null)) as { choices?: { message?: { content?: string } }[] } | null;
  const text = data?.choices?.[0]?.message?.content ?? '';
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as Record<string, unknown>;
  } catch {
    /* fora do formato: volta vazio e ela digita */
  }
  return cleanGlucose(raw);
}
