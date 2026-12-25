import { describe, expect, it } from 'vitest';
import { barItems, deltaText, levelOf, pinnedItem, sizeText, uptimeText, type ServerStatusDto } from './systemBar';

const GB = 1024 ** 3;
const status = (p: Partial<ServerStatusDto> = {}): ServerStatusDto => ({
  uptimeHours: 560,
  cpu: { cores: 4, usagePct: 18.4, load1: 0.72 },
  memory: { totalBytes: 16 * GB, availableBytes: 9.9 * GB, usedPct: 38 },
  temperatureC: 52,
  disks: [{ totalBytes: 930 * GB, freeBytes: 412 * GB, usedPct: 56 }],
  ...p,
});
const get = (id: string, s: ServerStatusDto | null, before: ServerStatusDto | null = null) => barItems(s, before).find((i) => i.id === id)!;

describe('barra do sistema', () => {
  it('mostra os valores no formato brasileiro', () => {
    expect(barItems(status()).map((i) => `${i.name}: ${i.value}`)).toEqual(['Processador: 18%', 'Memória: 6,1 de 16 GB', 'Temperatura: 52 °C', 'Disco livre: 412 GB', 'Carga: 0,7', 'Ligado há: 23 dias']);
  });

  it('sem leitura mostra traço, nunca um número', () => {
    expect(barItems(null).every((i) => i.value === '—' && i.detail === '' && i.level === 'ok')).toBe(true);
    // primeira leitura do processador vem vazia; servidor sem sensor ou sem disco visível
    const s = status({ cpu: { cores: 4, usagePct: null, load1: 0 }, temperatureC: null, disks: [] });
    expect(['cpu', 'temperature', 'disk'].map((id) => get(id, s).value)).toEqual(['—', '—', '—']);
  });

  it('compara com a leitura anterior', () => {
    expect(deltaText(18.4, 21.2)).toBe('▼ 3');
    expect(deltaText(53, 52)).toBe('▲ 1');
    expect(deltaText(52.4, 52.1)).toBe('');
    expect(deltaText(52, null)).toBe('');
    expect(deltaText(null, 52)).toBe('');
  });

  it('muda de nível exatamente nos limites da ficha', () => {
    expect([74, 75, 84, 85].map((v) => levelOf(v, 75, 85))).toEqual(['ok', 'warn', 'warn', 'late']);
    expect(levelOf(null, 75, 85)).toBe('ok');
    expect(get('temperature', status({ temperatureC: 87 })).level).toBe('late');
    expect(get('cpu', status({ cpu: { cores: 4, usagePct: 80, load1: 1 } })).level).toBe('warn');
  });

  it('com vários discos mostra o mais cheio', () => {
    const s = status({ disks: [{ totalBytes: 4000 * GB, freeBytes: 3000 * GB, usedPct: 25 }, { totalBytes: 100 * GB, freeBytes: 4 * GB, usedPct: 96 }] });
    expect(get('disk', s)).toMatchObject({ value: '4 GB', detail: '96% usado', level: 'late' });
  });

  it('prende o alerta mais grave', () => {
    expect(pinnedItem(barItems(status()))).toBeNull();
    const s = status({ cpu: { cores: 4, usagePct: 85, load1: 5 }, temperatureC: 90 });
    expect(pinnedItem(barItems(s))?.id).toBe('temperature');
    expect(get('load', s).detail).toBe('alta');
  });

  it('tamanhos e tempo ligado', () => {
    expect([sizeText(3.62 * 1024 * GB), sizeText(15.6 * GB)]).toEqual(['3,6 TB', '15,6 GB']);
    expect([0.4, 5.9, 25, 48].map(uptimeText)).toEqual(['menos de 1 h', '5 h', '1 dia', '2 dias']);
  });
});
