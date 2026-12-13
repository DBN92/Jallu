import { describe, expect, it } from 'vitest';
import { backupState, lastOkText, type BackupInfo } from './SystemsPage';

const base: BackupInfo = { ok: true, error: null, dest: '/media/HD2/LunaBackup', at: '', lastOk: null, stale: false, seconds: 130 };
const local = (y: number, m: number, d: number, h: number, min: number) => new Date(y, m - 1, d, h, min).toISOString();

describe('cartão da cópia de segurança', () => {
  it('estado', () => {
    expect(backupState(null)).toBe('off');
    expect(backupState({ ...base, ok: false })).toBe('down');
    expect(backupState({ ...base, stale: true })).toBe('stale');
    expect(backupState(base)).toBe('ok');
  });
  it('última cópia boa: hoje, ontem e outro dia', () => {
    const now = new Date(2026, 11, 13, 12, 21);
    const hoje = lastOkText({ ...base, lastOk: local(2026, 12, 13, 3, 21) }, now);
    expect(hoje.big).toBe('hoje 03:21');
    expect(hoje.small).toMatch(/· levou 2 min$/);
    expect(lastOkText({ ...base, ok: false, lastOk: local(2026, 12, 12, 3, 19) }, now)).toEqual({ big: 'ontem', small: '03:19 · a última falhou' });
    expect(lastOkText({ ...base, stale: true, lastOk: local(2026, 12, 10, 3, 18) }, now)).toEqual({ big: '10/12', small: '03:18 · atrasada' });
    expect(lastOkText({ ...base, ok: false }, now).big).toBe('nenhuma');
  });
});
