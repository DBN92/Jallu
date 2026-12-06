import { beforeEach, describe, expect, it } from 'vitest';
import type { LitterBoxDto } from '@luna/shared';
import { useLitterShow } from './LitterCelebration';

const box = (status: string, visit: { id: string; at: string } | null = null, extra: Partial<LitterBoxDto> = {}) =>
  ({ id: 'caixa', available: true, status, cats: [], lastVisit: visit ? { ...visit, catId: null, catName: 'Mia' } : null, ...extra }) as unknown as LitterBoxDto;

describe('animações da caixa de areia', () => {
  beforeEach(() => useLitterShow.setState({ queue: [], last: {}, status: {} }));

  it('caixa limpinha quando a limpeza termina (não na 1ª leitura nem no começo)', () => {
    const s = useLitterShow.getState();
    s.observe([box('clean')]); // 1ª leitura: só guarda
    expect(useLitterShow.getState().queue).toHaveLength(0);
    s.observe([box('standby')]);
    expect(useLitterShow.getState().queue).toMatchObject([{ kind: 'clean', manual: false }]);
    s.observe([box('standby')]);
    s.observe([box('clean')]); // começou: ainda nada
    s.observe([box('level')]);
    expect(useLitterShow.getState().queue).toHaveLength(1);
    s.observe([box('standby', null, { cleanManual: true })]);
    expect(useLitterShow.getState().queue.map((x) => [x.kind, x.manual])).toEqual([['clean', false], ['clean', true]]);
  });

  it('caixa ficando indisponível no meio não conta como limpeza terminada', () => {
    const s = useLitterShow.getState();
    s.observe([box('clean')]);
    s.observe([box('clean', null, { available: false })]);
    expect(useLitterShow.getState().queue).toHaveLength(0);
  });

  it('gatinho aliviado quando há visita nova e recente', () => {
    const s = useLitterShow.getState();
    s.observe([box('standby', { id: 'a', at: new Date().toISOString() })]);
    s.observe([box('standby', { id: 'b', at: new Date().toISOString() })]);
    expect(useLitterShow.getState().queue).toMatchObject([{ kind: 'visit', catName: 'Mia' }]);
  });
});
