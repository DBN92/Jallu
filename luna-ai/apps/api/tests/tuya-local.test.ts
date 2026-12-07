import { createCipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TuyaLocal, frame, frame35, localCandidates, open35, sendLocal, type RegistryItem } from '../src/integrations/tuya/local';
import { makeApp, type TestCtx } from './helpers';

let ctx: TestCtx | undefined;
let server: Server | undefined;
afterEach(async () => {
  await ctx?.app.close();
  server?.close();
  ctx = server = undefined;
});

/** Aparelho 3.3 falso: responde ao comando com o código informado (null = fica mudo) */
const fakeDevice = (code: number | null) =>
  new Promise<number>((res) => {
    server = createServer((s) => s.on('error', () => undefined).on('data', (d) => {
      const ret = Buffer.alloc(4);
      ret.writeUInt32BE(code ?? 0);
      if (code !== null) s.write(frame(1, d.readUInt32BE(8), ret));
    })).listen(0, '127.0.0.1', () => res((server!.address() as { port: number }).port));
  });
const send = (port: number) => sendLocal('127.0.0.1', '3.3', '0123456789abcdef', 'aparelho1234', { 20: true }, 300, port);

describe('Tuya pela rede local', () => {
  it('acha sozinho as luzes e tomadas Tuya no registro do HA', () => {
    const e = (platform: string, uniqueId: string, o: Partial<RegistryItem> = {}): RegistryItem => ({ platform, uniqueId, category: null, ...o });
    const id = 'eb0cea852534a467d3nj7e';
    const r = localCandidates(new Map([
      ['light.sala', e('tuya', `tuya.${id}switch_led`)],
      ['switch.tomada', e('tuya', `tuya.${id}switch_1`)],
      ['light.cama', e('switch_as_x', 'x', { source: { entityId: 'switch.tomada', invert: false } })],
      ['light.invertida', e('switch_as_x', 'x', { source: { entityId: 'switch.tomada', invert: true } })],
      ['switch.trava', e('tuya', `tuya.${id}child_lock`, { category: 'config' })],
      ['switch.caixa', e('tuya', `tuya.${id}auto_clean`)],
      ['light.outra', e('hue', `tuya.${id}switch_led`)],
    ]));
    expect(Object.fromEntries(r)).toEqual({ 'light.sala': { deviceId: id, code: 'switch_led' }, 'switch.tomada': { deviceId: id, code: 'switch_1' }, 'light.cama': { deviceId: id, code: 'switch_1' } });
  });

  it('aparelho novo na rede entra sozinho; categoria fora da lista não', async () => {
    const id = 'eb0cea852534a467d3nj7e';
    const udpKey = createHash('md5').update('yGAdlopoPVldABfn').digest();
    const cloud = vi.fn(async () => ({ key: '0123456789abcdef', category, dps: { switch_1: 1 } }));
    const file = join(mkdtempSync(join(tmpdir(), 'luna-')), 'tuya.json');
    let category = 'cz';
    for (category of ['cz', 'qn']) {
      const local = new TuyaLocal(async () => new Map([['switch.nova', { deviceId: id, code: 'switch_1' }]]), cloud, file, () => undefined);
      await local.sync();
      expect(local.handles('switch.nova')).toBe(false); // ainda não apareceu na rede
      local.onAnnounce(frame35(0, 0x13, Buffer.from(JSON.stringify({ gwId: id, version: '3.5' })), udpKey), '192.168.0.9');
      await local.sync();
      expect(local.handles('switch.nova')).toBe(category === 'cz');
    }
    expect(cloud).toHaveBeenCalledTimes(2);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('protocolo 3.5: combina a sessão e manda o comando', async () => {
    const key = Buffer.from('0123456789abcdef');
    const mac = (d: Buffer) => createHmac('sha256', key).update(d).digest();
    let got: unknown;
    const port = await new Promise<number>((res) => {
      server = createServer((s) => {
        let nonce: Buffer;
        let sk: Buffer;
        const remote = randomBytes(16);
        let buf = Buffer.alloc(0);
        s.on('error', () => undefined).on('data', (d) => {
          buf = Buffer.concat([buf, d]);
          while (buf.length >= 18 && buf.length >= 22 + buf.readUInt32BE(14)) {
            const f = buf.subarray(0, 22 + buf.readUInt32BE(14));
            buf = buf.subarray(f.length);
            const cmd = f.readUInt32BE(10);
            if (cmd === 3) {
              nonce = open35(f, key);
              s.write(frame35(1, 4, Buffer.concat([Buffer.alloc(4), remote, mac(nonce)]), key));
            } else if (cmd === 5) {
              expect(open35(f, key).equals(mac(remote))).toBe(true);
              sk = createCipheriv('aes-128-gcm', key, nonce.subarray(0, 12)).update(Buffer.from(nonce.map((b, i) => b ^ remote[i]!)));
            } else if (cmd === 13) {
              got = JSON.parse(open35(f, sk).subarray(15).toString()).data.dps;
              s.write(frame35(2, 13, Buffer.alloc(4), sk));
            }
          }
        });
      }).listen(0, '127.0.0.1', () => res((server!.address() as { port: number }).port));
    });
    await sendLocal('127.0.0.1', '3.5', key.toString(), 'aparelho1234', { 20: true }, 1000, port);
    expect(got).toEqual({ 20: true });
  });

  it('opção por aparelho, e nome de coisa que esquenta começa desligado', async () => {
    ctx = await makeApp();
    const power = vi.fn(async () => true);
    ctx.app.services.devices.setLocalPower({ handles: () => true, power });
    expect((await ctx.inject('GET', '/api/devices/switch.aquecedor')).json.localControl).toBe(false);
    expect((await ctx.inject('PATCH', '/api/devices/switch.aquecedor', { localControl: true })).json.localControl).toBe(true);
    expect((await ctx.inject('PATCH', '/api/devices/light.luz_da_sala', { localControl: false })).json.localControl).toBe(false);
    await ctx.inject('POST', '/api/devices/light.luz_da_sala/turn-on');
    expect(power).not.toHaveBeenCalled();
  });

  it('só confirma quando o aparelho aceita', async () => {
    await expect(send(await fakeDevice(0))).resolves.toBeUndefined();
    server!.close();
    await expect(send(await fakeDevice(1))).rejects.toThrow('recusou');
    server!.close();
    await expect(send(await fakeDevice(null))).rejects.toThrow('não respondeu');
  });

  it('comando local não passa pelo HA e devolve o estado novo na hora', async () => {
    ctx = await makeApp();
    const call = vi.spyOn(ctx.app.services.ha, 'callService');
    const power = vi.fn(async () => true);
    ctx.app.services.devices.setLocalPower({ handles: () => true, power });
    const now = (await ctx.inject('GET', '/api/devices/light.luz_da_sala')).json.isOn as boolean;
    const r = await ctx.inject('POST', `/api/devices/light.luz_da_sala/turn-${now ? 'off' : 'on'}`);
    expect(r.json.isOn).toBe(!now);
    expect((await ctx.inject('GET', '/api/devices/light.luz_da_sala')).json.isOn).toBe(!now);
    expect(call).not.toHaveBeenCalled();
    // Brilho continua pelo HA
    await ctx.inject('POST', '/api/devices/light.luz_da_sala/brightness', { brightness: 40 });
    expect(power).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('sem resposta local, usa o HA', async () => {
    ctx = await makeApp();
    ctx.app.services.devices.setLocalPower({ handles: () => true, power: async () => false });
    const call = vi.spyOn(ctx.app.services.ha, 'callService');
    expect((await ctx.inject('POST', '/api/devices/light.luz_da_sala/turn-on')).json.isOn).toBe(true);
    expect(call).toHaveBeenCalledOnce();
  });

  it('todas as luzes: manda juntas', async () => {
    ctx = await makeApp();
    let active = 0;
    let peak = 0;
    ctx.app.services.devices.setLocalPower({
      handles: () => true,
      power: async () => {
        peak = Math.max(peak, ++active);
        await new Promise((r) => setTimeout(r, 100));
        active--;
        return true;
      },
    });
    const r = await ctx.app.services.devices.bulk('light', 'turn_off', { source: 'ui' });
    expect(r.length).toBeGreaterThan(1);
    expect(peak).toBe(r.length);
  });
});
