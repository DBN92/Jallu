import { describe, expect, it } from 'vitest';
import { agoText, parkTitle, whenText } from './Parking';
import { compareFuel } from './FuelCompare';

const p = (o: object) => ({ lat: 0, lon: 0, acc: null, at: '', via: 'app' as const, distM: null, home: false, ...o });

describe('Onde estacionei (textos)', () => {
  it('título pela distância', () => {
    expect(parkTitle(p({ home: true, distM: 40 }))).toBe('Em casa');
    expect(parkTitle(p({ distM: 2340 }))).toBe('A 2,3 km de casa');
    expect(parkTitle(p({ distM: 347 }))).toBe('A 350 m de casa');
    expect(parkTitle(p({}))).toBe('Estacionado');
  });
  it('quando', () => {
    const now = new Date(2026, 11, 13, 14, 52);
    expect(whenText(new Date(2026, 11, 13, 14, 12).toISOString(), now)).toBe('hoje 14:12');
    expect(whenText(new Date(2026, 11, 12, 19, 40).toISOString(), now)).toBe('ontem 19:40');
    expect(whenText(new Date(2026, 11, 10, 8, 5).toISOString(), now)).toBe('10/12 08:05');
    expect(agoText(new Date(2026, 11, 13, 14, 12).toISOString(), now)).toBe('há 40 min');
  });
});

describe('Etanol ou gasolina (tela = servidor)', () => {
  it('mesma conta do servidor', () => {
    const st = { gasKmL: 11.6, ethKmL: 8.4, ethanolRatio: 0.72, tankL: 41 };
    expect(compareFuel(st, 6.29, 4.19)).toMatchObject({ winner: 'etanol', real: true, ethanolMax: 4.53, gasPerKm: 0.54, ethPerKm: 0.5 });
    expect(compareFuel(st, 6.29, 4.79).winner).toBe('gasolina');
    expect(compareFuel(st, 6.29, 4.5).winner).toBe('empate');
    expect(compareFuel({ ethanolRatio: 0.7 }, 6, 4)).toMatchObject({ winner: 'etanol', real: false, gasPerKm: null, saving: null });
  });
});
