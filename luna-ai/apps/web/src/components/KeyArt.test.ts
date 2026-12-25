import { describe, expect, it } from 'vitest';
import { dvKind } from './KeyArt';

const d = (entityId: string, name: string, category = 'switches') => ({ entityId, name, category } as Parameters<typeof dvKind>[0]);

describe('dvKind', () => {
  it('escolhe o desenho pelo tipo e pelo nome', () => {
    expect(dvKind(d('light.sala', 'Luz da sala', 'lighting'))).toBe('light');
    expect(dvKind(d('light.fita', 'Fita LED da TV', 'lighting'))).toBe('led');
    expect(dvKind(d('fan.quarto', 'Quarto', 'climate'))).toBe('fan');
    expect(dvKind(d('switch.vent', 'Ventilador da sala'))).toBe('fan');
    expect(dvKind(d('media_player.sala', 'Sala', 'other'))).toBe('tv');
    expect(dvKind(d('switch.tv', 'TV do quarto'))).toBe('tv');
    expect(dvKind(d('switch.cafe', 'Cafeteira'))).toBe('coffee');
    expect(dvKind(d('climate.quarto', 'Quarto', 'climate'))).toBe('climate');
    expect(dvKind(d('switch.ar', 'Ar do quarto'))).toBe('climate');
    expect(dvKind(d('switch.tomada', 'Carregador', 'outlets'))).toBe('outlet');
    expect(dvKind(d('vacuum.robo', 'Robô', 'vacuum'))).toBe('outlet');
  });
});
