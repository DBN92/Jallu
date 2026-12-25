import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ServiceControlDto } from '@luna/shared';
import { ControlService, socketSend, type ControlSend } from '../src/modules/control/control.service';
import { SystemsService } from '../src/modules/systems/systems.service';
import { makeApp, type TestCtx } from './helpers';

const item = (o: Partial<ServiceControlDto>): ServiceControlDto => ({ id: 'immich', name: 'Immich', emoji: '🖼', level: 'normal', warning: null, system: null, state: 'ligado', running: 1, total: 1, error: null, last: null, ...o });
const fake = (items: ServiceControlDto[]) => {
  const sets: Record<string, unknown>[] = [];
  const send: ControlSend = async (req) => {
    if (req.op === 'set') sets.push(req);
    return { ok: true, items };
  };
  return { sets, send };
};

describe('Ligar e desligar serviços (API)', () => {
  let ctx: TestCtx;
  afterEach(async () => ctx?.app.close());

  it('exige login de administrador e CSRF', async () => {
    const f = fake([item({})]);
    ctx = await makeApp({}, { login: true, controlSend: f.send });
    const anon = await ctx.app.inject({ method: 'GET', url: '/api/service-control' });
    expect(anon.statusCode).toBe(401);
    const noCsrf = await ctx.app.inject({ method: 'POST', url: '/api/service-control/immich', headers: { cookie: ctx.cookies }, payload: { on: false } });
    expect(noCsrf.statusCode).toBe(403);
    await ctx.app.services.db.user.updateMany({ data: { role: 'user' } });
    expect((await ctx.inject('GET', '/api/service-control')).status).toBe(403);
    expect((await ctx.inject('POST', '/api/service-control/immich', { on: false })).status).toBe(403);
    expect(f.sets).toEqual([]);
  });

  it('desliga e liga; forte pede o nome; fixo e desconhecido são recusados', async () => {
    const f = fake([item({}), item({ id: 'beemash', name: 'BeeMash', level: 'forte' }), item({ id: 'tailscale', name: 'Tailscale', level: 'fixo' })]);
    ctx = await makeApp({}, { login: true, controlSend: f.send });
    const post = (id: string, body: unknown) => ctx.inject('POST', `/api/service-control/${id}`, body);
    expect((await post('immich', { on: false })).status).toBe(200);
    expect(f.sets).toEqual([{ op: 'set', id: 'immich', on: false, by: 'Dan' }]);
    expect((await post('beemash', { on: false })).status).toBe(400);
    expect((await post('beemash', { on: false, confirm: 'BeeMash' })).status).toBe(200);
    expect((await post('beemash', { on: true })).status).toBe(200);
    expect((await post('tailscale', { on: false })).status).toBe(403);
    expect((await post('outro', { on: false })).status).toBe(404);
    expect((await post('immich', { on: 'nao' })).status).toBe(400);
    expect((await post('IMMICH;ls', { on: false })).status).toBe(400);
    expect(f.sets).toHaveLength(3);
  });

  it('sem o ajudante: mostra indisponível e não quebra', async () => {
    ctx = await makeApp({}, { login: true, controlSend: async () => Promise.reject(new Error('ENOENT')) });
    expect((await ctx.inject('GET', '/api/service-control')).json).toEqual({ available: false, items: [] });
    expect((await ctx.inject('POST', '/api/service-control/immich', { on: false })).status).toBe(503);
  });
});

describe('Monitor de sistemas', () => {
  it('não avisa queda do que foi desligado de propósito, mas avisa as outras', async () => {
    const off = fake([item({ system: 'PetDia', state: 'desligado', last: { on: false, by: 'Dan', at: 1 } }), item({ system: 'WorkOps', state: 'desligado', last: null })]);
    const control = new ControlService(off.send);
    const svc = new SystemsService(mkdtempSync(join(tmpdir(), 'sys-')), (async () => Promise.reject(new Error('x'))) as unknown as typeof fetch, async () => null);
    svc.isOff = (n) => control.isOff(n);
    const sent: string[] = [];
    svc.notify = (t) => sent.push(t);
    for (const name of ['PetDia', 'WorkOps']) svc.save({ name, emoji: '🐾', url: 'http://x.local', unit: null });
    for (let i = 0; i < 4; i++) await svc.checkAll();
    expect(sent).toEqual(['WorkOps fora do ar']);
  });
});

// O ajudante de verdade, com um "docker" falso que guarda o estado em arquivo
const HELPER = resolve(import.meta.dirname, '../../../infra/controle/luna-controle.py');
const hasPython = (() => {
  try {
    execFileSync('python3', ['--version']);
    return process.platform === 'linux';
  } catch {
    return false;
  }
})();

describe.skipIf(!hasPython)('Ajudante luna-controle', () => {
  let proc: ChildProcess | null = null;
  afterEach(() => void proc?.kill('SIGKILL'));

  const start = async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ctl-'));
    const db = join(dir, 'containers.json');
    writeFileSync(db, JSON.stringify([
      ['smartwaiter-db-1', 'running', 'smartwaiter', 'db'],
      ['smartwaiter-backend-1', 'running', 'smartwaiter', 'backend'],
      ['smartwaiter-webcam-1', 'exited', 'smartwaiter', 'webcam'],
      ['tailscale', 'running', '', ''],
      ['intruso', 'running', 'intruso', 'x'],
    ]));
    const docker = join(dir, 'docker');
    writeFileSync(docker, `#!/usr/bin/env python3
import json, sys
a = sys.argv[1:]
open(${JSON.stringify(join(dir, 'log'))}, 'a').write(' '.join(a) + '\\n')
c = json.load(open(${JSON.stringify(db)}))
if a[0] == 'ps':
    for x in c: print('\\t'.join(x))
elif a[0] == 'inspect':
    print('healthy')
elif a[0] in ('start', 'stop'):
    for x in c:
        if x[0] in a: x[1] = 'running' if a[0] == 'start' else 'exited'
    json.dump(c, open(${JSON.stringify(db)}, 'w'))
`);
    chmodSync(docker, 0o755);
    const sock = join(dir, 's');
    proc = spawn('python3', ['-I', HELPER], { env: { ...process.env, CONTROLE_SOCK: sock, CONTROLE_ESTADO: join(dir, 'estado.json'), CONTROLE_DOCKER: docker, CONTROLE_USUARIO: userInfo().username }, stdio: 'ignore' });
    for (let i = 0; i < 100 && !existsSync(sock); i++) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 50));
    const send = socketSend(sock);
    const settle = async () => {
      for (let i = 0; i < 100; i++) {
        const it = (await send({ op: 'list' })).items!.find((x) => x.id === 'smartwaiter')!;
        if (!it.state.endsWith('ando')) return it;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error('não terminou');
    };
    return { send, settle, log: () => (existsSync(join(dir, 'log')) ? readFileSync(join(dir, 'log'), 'utf8') : '').split('\n').filter((l) => l && !l.startsWith('ps')) };
  };

  it('desliga e liga na ordem certa, sem tocar na webcam nem em outros containers', async () => {
    const h = await start();
    expect(await h.settle()).toMatchObject({ state: 'ligado', running: 2, total: 2, last: null });
    expect(await h.send({ op: 'set', id: 'smartwaiter', on: false, by: 'Dan' })).toEqual({ ok: true });
    expect(await h.settle()).toMatchObject({ state: 'desligado', running: 0, last: { on: false, by: 'Dan' } });
    const policy = 'update --restart unless-stopped smartwaiter-db-1 smartwaiter-backend-1';
    expect(h.log()).toEqual([policy, 'stop -t 30 smartwaiter-backend-1', 'stop -t 30 smartwaiter-db-1']);
    await h.send({ op: 'set', id: 'smartwaiter', on: true, by: 'Dan' });
    expect(await h.settle()).toMatchObject({ state: 'ligado', error: null, last: { on: true } });
    const log = h.log().slice(3);
    expect(log[0]).toBe(policy);
    expect(log[1]).toBe('start smartwaiter-db-1');
    expect(log.at(-1)).toBe('start smartwaiter-backend-1');
    expect(h.log().join(' ')).not.toMatch(/webcam|intruso|tailscale/);
  });

  it('recusa fixo, desconhecido e pedido malformado', async () => {
    const h = await start();
    expect(await h.send({ op: 'set', id: 'tailscale', on: false })).toMatchObject({ ok: false, code: 'fixo' });
    for (const bad of [{ op: 'set', id: 'intruso', on: false }, { op: 'set', id: ['smartwaiter'], on: false }, { op: 'set', id: 'smartwaiter', on: 'x' }, { op: 'rm' }]) expect((await h.send(bad)).ok).toBe(false);
    expect(h.log()).toEqual([]);
    expect((await h.send({ op: 'list' })).items!.map((i) => i.id)).toEqual(['smartwaiter', 'tailscale']);
  });
});
