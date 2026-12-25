import { describe, expect, it } from 'vitest';
import { gluNum, reportText, suggestMoment, weekRows } from './Glucose';
import type { GlucoseStatus, Glucose } from '../../stores/luiza';

const settings: GlucoseStatus['settings'] = {
  fasting: 95,
  after1h: 140,
  after2h: 120,
  afterHours: 1,
  reminders: { jejum: { on: true, at: '06:45' }, cafe: { on: true, at: '08:30' }, almoco: { on: true, at: '13:30' }, jantar: { on: true, at: '21:00' } },
  notifyPapai: false,
};
const at = (d: string, t: string) => new Date(`${d}T${t}:00`).toISOString();
const e = (d: string, t: string, value: number, moment: Glucose['moment'], high = false, note: string | null = null): Glucose => ({
  id: `${d}${t}`,
  at: at(d, t),
  value,
  moment,
  note,
  source: 'digitado',
  by: 'Mamãe',
  label: { jejum: 'Jejum', cafe: '1h após café', almoco: '1h após almoço', jantar: '1h após jantar', dormir: 'Antes de dormir', outro: 'Outro' }[moment],
  limit: moment === 'jejum' ? 95 : 140,
  high,
});
const status = (entries: Glucose[], todayDone: Partial<Record<'jejum' | 'cafe' | 'almoco' | 'jantar', boolean>> = {}): GlucoseStatus => ({
  settings,
  today: (['jejum', 'cafe', 'almoco', 'jantar'] as const).map((m) => ({ moment: m, label: m, entry: todayDone[m] ? e('2026-12-06', '07:00', 90, m) : null, remindAt: null })),
  entries,
  week: { days: 7, count: entries.length, inTargetPct: null, avgFasting: null, avgAfter: null, above: 0, aboveText: '' },
});

describe('Glicemia no app', () => {
  it('sugere o momento pela hora', () => {
    const d = (h: number, m = 0) => new Date(2026, 11, 6, h, m);
    expect(suggestMoment(d(6, 50), status([]))).toBe('jejum');
    expect(suggestMoment(d(8, 40), status([], { jejum: true }))).toBe('cafe');
    expect(suggestMoment(d(13, 35), status([], { jejum: true, cafe: true }))).toBe('almoco');
    expect(suggestMoment(d(21, 10), status([]))).toBe('jantar');
    expect(suggestMoment(d(23, 30), status([], { jantar: true }))).toBe('dormir');
  });
  it('aceita só valores possíveis', () => {
    expect(gluNum('132')).toBe(132);
    expect(gluNum('9')).toBe(null);
    expect(gluNum('')).toBe(null);
    expect(gluNum('700')).toBe(null);
  });
  it('monta a tabela da semana e o relatório', () => {
    const list = [e('2026-12-06', '13:35', 148, 'almoco', true, 'macarrão'), e('2026-12-06', '06:50', 88, 'jejum'), e('2026-12-04', '06:55', 97, 'jejum', true)];
    const rows = weekRows(list, '2026-12-06');
    expect(rows).toHaveLength(7);
    expect(rows[0]!.cells.almoco!.value).toBe(148);
    expect(rows[2]!.cells.jejum!.value).toBe(97);
    expect(rows[1]!.cells.jejum).toBe(null);
    const t = reportText(status(list), 'Mamãe da Luiza', 7, '2026-12-06');
    expect(t).toContain('30/11 a 06/12 · 3 medições');
    expect(t).toContain('Dentro da meta: 33% (2 acima)');
    expect(t).toContain('1h almoço 148↑ (macarrão)');
  });
});
