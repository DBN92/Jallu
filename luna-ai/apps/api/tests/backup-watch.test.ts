import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BackupWatch } from '../src/modules/server/backup-watch';
import { makeApp, type TestCtx } from './helpers';

const dirs: string[] = [];
let ctx: TestCtx | undefined;
afterEach(async () => {
  await ctx?.app.close();
  ctx = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'bk-'));
  dirs.push(d);
  return d;
};
const put = (d: string, s: object) => writeFileSync(join(d, 'backup-status.json'), JSON.stringify(s));

describe('Cópia de segurança: vigia', () => {
  it('fica quieto sem configuração e com cópia em dia', () => {
    const d = tmp();
    let t = Date.parse('2026-12-13T10:00:00Z');
    const w = new BackupWatch(d, () => new Date(t));
    const sent: string[] = [];
    w.notify = (title, body) => sent.push(`${title}: ${body}`);
    w.check();
    expect(w.status()).toBeNull();
    put(d, { ok: true, error: null, dest: '/media/HD2/LunaBackup', at: '2026-12-13T06:20:00Z', lastOk: '2026-12-13T06:20:00Z', kept: 3 });
    w.check();
    expect(sent).toHaveLength(0);
    expect(w.status()).toMatchObject({ ok: true, stale: false });
    // 2 dias sem cópia nova: avisa uma vez
    t = Date.parse('2026-12-15T10:00:00Z');
    w.check();
    w.check();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/^Cópia de segurança com problema: O servidor ficou desligado/);
  });

  it('avisa a falha uma vez, com a mensagem do script', () => {
    const d = tmp();
    const w = new BackupWatch(d, () => new Date('2026-12-13T10:00:00Z'));
    const sent: string[] = [];
    w.notify = (_t, body) => sent.push(body);
    put(d, { ok: false, error: 'O HD da cópia não está montado (/media/HD2 não existe).', dest: '/media/HD2', at: '2026-12-13T06:20:00Z', lastOk: '2026-12-12T06:20:00Z' });
    w.check();
    w.check();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/não está montado.*Última cópia boa: 12\/12/);
    // Voltou a funcionar: some o aviso
    put(d, { ok: true, error: null, dest: '/media/HD2/LunaBackup', at: '2026-12-13T09:00:00Z', lastOk: '2026-12-13T09:00:00Z' });
    w.check();
    expect(sent).toHaveLength(1);
  });

  it('rota mostra a situação', async () => {
    ctx = await makeApp();
    const r = await ctx.inject('GET', '/api/backup');
    expect(r.status).toBe(200);
    expect(r.json).toHaveProperty('backup');
    expect((await ctx.app.inject({ method: 'GET', url: '/api/backup' })).statusCode).toBe(401);
  });
});
