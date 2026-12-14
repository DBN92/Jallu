import { describe, expect, it } from 'vitest';
import { xmasKind } from './XmasArt';

describe('xmasKind', () => {
  it('reconhece árvore e cortina de Natal pelo nome', () => {
    expect(xmasKind('Árvore de Natal')).toBe('tree');
    expect(xmasKind('arvore')).toBe('tree');
    expect(xmasKind('Pinheiro da sala')).toBe('tree');
    expect(xmasKind('Cortina de Natal')).toBe('curtain');
    expect(xmasKind('Cortina de LED')).toBe('curtain');
  });
  it('ignora os outros aparelhos', () => {
    expect(xmasKind('Cortina da sala')).toBeNull();
    expect(xmasKind('Luz da sala')).toBeNull();
    expect(xmasKind('Natal')).toBeNull();
  });
});
