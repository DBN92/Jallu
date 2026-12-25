// Conversa com o adaptador OBD2 Bluetooth (BLE) do carro pelo BlueZ do servidor (D-Bus do sistema, root).
// Só LÊ: bateria, luz de defeito, códigos, km. Nunca apaga códigos nem muda nada no carro.
// Uso: sudo node scripts/obd.mjs --teste [MAC]   (mostra tudo o que o carro informa)
import dbus from 'dbus-next';
import * as elm from './obd-elm.mjs';

const { Variant } = dbus;
const BLUEZ = 'org.bluez';
const NAME_RE = /obd|elm|v-?link|vgate|konnwei|icar|veepeak|carista|obdlink/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);
const fmt = (n, d = 1) => n.toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });
const short = (uuid) => (/^0000([0-9a-f]{4})-0000-1000-8000-00805f9b34fb$/i.test(uuid) ? uuid.slice(4, 8) : uuid).toLowerCase();

async function objects(bus) {
  const root = await bus.getProxyObject(BLUEZ, '/');
  return root.getInterface('org.freedesktop.DBus.ObjectManager').GetManagedObjects();
}
const val = (props, k) => props?.[k]?.value;

/**
 * Acha o adaptador: pelo MAC, ou pelo nome (OBDII, ELM327…). Sempre procura de novo (até 20 s) e só volta
 * quando o adaptador está anunciando AGORA (tem sinal/RSSI): conectar num endereço antigo guardado pelo
 * BlueZ dá “le-connection-abort-by-local”.
 */
async function findDevice(bus, mac) {
  const match = (objs) =>
    Object.entries(objs).find(([, ifs]) => {
      const d = ifs['org.bluez.Device1'];
      if (!d) return false;
      return mac ? String(val(d, 'Address')).toUpperCase() === mac.toUpperCase() : NAME_RE.test(String(val(d, 'Name') ?? val(d, 'Alias') ?? ''));
    });
  let objs = await objects(bus);
  const adapterPath = Object.keys(objs).find((p) => objs[p]['org.bluez.Adapter1']);
  if (!adapterPath) throw new Error('O servidor não tem placa Bluetooth ligada.');
  const adapter = (await bus.getProxyObject(BLUEZ, adapterPath)).getInterface('org.bluez.Adapter1');
  const known = match(objs);
  if (known && val(known[1]['org.bluez.Device1'], 'Connected')) return { path: known[0], props: known[1]['org.bluez.Device1'], adapter, rssi: null };
  try {
    await adapter.SetDiscoveryFilter({ Transport: new Variant('s', 'le'), DuplicateData: new Variant('b', true) });
  } catch {
    /* filtro é só ajuda */
  }
  log('Procurando o adaptador (até 20 s)…');
  await adapter.StartDiscovery().catch(() => undefined);
  let hit = null;
  try {
    for (let i = 0; i < 40 && !hit; i++) {
      await sleep(500);
      objs = await objects(bus);
      const m = match(objs);
      if (m && val(m[1]['org.bluez.Device1'], 'RSSI') != null) hit = m;
    }
  } finally {
    await adapter.StopDiscovery().catch(() => undefined);
  }
  if (!hit) {
    if (known) throw new Error('O adaptador não está anunciando agora. Confira a luz dele, gire a chave e feche qualquer app de OBD2 no celular (ele só conversa com um aparelho por vez).');
    throw new Error('Não achei o adaptador. Ele está plugado e com a luz acesa? Alguns desligam com o carro parado: gire a chave.');
  }
  const d = hit[1]['org.bluez.Device1'];
  return { path: hit[0], props: d, adapter, rssi: val(d, 'RSSI') };
}

/** Os dois “canos” do adaptador: um para mandar (write) e outro por onde ele responde (notify) */
function pickChannels(objs, devPath) {
  const chars = Object.entries(objs)
    .filter(([p, ifs]) => p.startsWith(devPath + '/') && ifs['org.bluez.GattCharacteristic1'])
    .map(([p, ifs]) => {
      const c = ifs['org.bluez.GattCharacteristic1'];
      return { path: p, uuid: short(String(val(c, 'UUID'))), flags: val(c, 'Flags') ?? [] };
    })
    // serviços padrão do Bluetooth (nome do aparelho, bateria, fabricante) não interessam
    .filter((c) => !/^2a[0-9a-f]{2}$/.test(c.uuid));
  const rank = (c, want) => (want.includes(c.uuid) ? 0 : 1);
  const notify = chars.filter((c) => c.flags.includes('notify') || c.flags.includes('indicate')).sort((a, b) => rank(a, ['fff1', 'ffe1']) - rank(b, ['fff1', 'ffe1']))[0];
  // Onde mandar: tenta na ordem (fff2, ffe1, fff1…), primeiro sem confirmação (é o que as cópias aceitam melhor)
  const writes = chars
    .filter((c) => c.flags.includes('write') || c.flags.includes('write-without-response'))
    .sort((a, b) => rank(a, ['fff2', 'ffe1', 'fff1']) - rank(b, ['fff2', 'ffe1', 'fff1']) || ['fff2', 'ffe1', 'fff1'].indexOf(a.uuid) - ['fff2', 'ffe1', 'fff1'].indexOf(b.uuid))
    .flatMap((c) => [...(c.flags.includes('write-without-response') ? [{ ...c, type: 'command' }] : []), ...(c.flags.includes('write') ? [{ ...c, type: 'request' }] : [])]);
  const write = writes[0];
  return { notify, write, writes, all: chars };
}

export async function session(mac, { verbose = false } = {}) {
  const bus = dbus.systemBus();
  const raw = {};
  let device = null;
  try {
    let dev = await findDevice(bus, mac);
    const name = val(dev.props, 'Name') ?? val(dev.props, 'Alias') ?? '?';
    const address = val(dev.props, 'Address');
    if (verbose && dev.rssi != null) log(`Achei ${name} · sinal ${dev.rssi} dBm${dev.rssi < -88 ? ' (fraco: o servidor está longe do carro)' : ''}`);
    let devObj = await bus.getProxyObject(BLUEZ, dev.path);
    device = devObj.getInterface('org.bluez.Device1');
    let devProps = devObj.getInterface('org.freedesktop.DBus.Properties');
    let connected = (await devProps.Get('org.bluez.Device1', 'Connected')).value;
    let lastErr = '';
    for (let i = 0; !connected && i < 4; i++) {
      try {
        if (verbose) log(`Conectando (tentativa ${i + 1} de 4)…`);
        await device.Connect();
        connected = true;
      } catch (e) {
        lastErr = String(e?.text ?? e?.message ?? e);
        if (verbose) log(`  não deu: ${lastErr}`);
        if (i === 3) break;
        // Na 3ª tentativa: esquece o registro antigo desse adaptador (nunca foi pareado) e procura do zero
        if (i === 1 && !val(dev.props, 'Paired')) await dev.adapter.RemoveDevice(dev.path).catch(() => undefined);
        await sleep(1000);
        dev = await findDevice(bus, address);
        devObj = await bus.getProxyObject(BLUEZ, dev.path);
        device = devObj.getInterface('org.bluez.Device1');
        devProps = devObj.getInterface('org.freedesktop.DBus.Properties');
      }
    }
    if (!connected) throw new Error(`Não consegui conectar no adaptador (${lastErr}). Feche apps de OBD2 no celular, deixe a chave girada e tente de novo. Se o sinal estiver fraco, o servidor está longe demais do carro.`);
    let resolved = false;
    for (let i = 0; i < 20 && !resolved; i++) {
      resolved = !!(await devProps.Get('org.bluez.Device1', 'ServicesResolved').catch(() => ({ value: false }))).value;
      if (!resolved) await sleep(500);
    }
    const ch = pickChannels(await objects(bus), dev.path);
    // sem os canais = a ligação caiu antes de o adaptador mostrar o que tem (sinal fraco): vale recomeçar
    if (!resolved || !ch.all.length) throw new Error('A conexão caiu antes de o adaptador mostrar os canais.');
    if (verbose) {
      log(`✓ Conectado em ${name} (${address})`);
      log(`  canais: ${ch.all.map((c) => `${c.uuid} [${c.flags.join(',')}]`).join(' · ') || 'nenhum'}`);
    }
    if (!ch.notify || !ch.write) throw new Error('O adaptador conectou, mas não achei os canais de conversa. Mande este resultado.');
    const nObj = await bus.getProxyObject(BLUEZ, ch.notify.path);
    const nChar = nObj.getInterface('org.bluez.GattCharacteristic1');
    let buf = '';
    nObj.getInterface('org.freedesktop.DBus.Properties').on('PropertiesChanged', (iface, changed) => {
      if (iface === 'org.bluez.GattCharacteristic1' && changed.Value) buf += Buffer.from(changed.Value.value).toString('latin1');
    });
    const errText = (e) => String(e?.text ?? e?.message ?? e);
    for (let i = 0; ; i++) {
      try {
        await nChar.StartNotify();
        break;
      } catch (e) {
        if (verbose) log(`  ligar o canal de resposta (${ch.notify.uuid}) não deu: ${errText(e)}`);
        if (i === 2) throw new Error(`O adaptador conectou, mas não liga o canal de resposta (${errText(e)}). Mande este resultado.`);
        await sleep(800);
      }
    }

    // Descobre por onde o adaptador aceita os pedidos: manda “ATI” (só pergunta a versão) em cada jeito
    let wChar = null;
    let writeType = 'command';
    const writeRaw = async (cmd) => {
      const data = Buffer.from(cmd + '\r', 'latin1');
      for (let i = 0; i < data.length; i += 20) await wChar.WriteValue(data.subarray(i, i + 20), { type: new Variant('s', writeType) });
    };
    for (const w of ch.writes) {
      wChar = (await bus.getProxyObject(BLUEZ, w.path)).getInterface('org.bluez.GattCharacteristic1');
      writeType = w.type;
      buf = '';
      try {
        await writeRaw('ATI');
      } catch (e) {
        if (/not connected/i.test(errText(e))) throw new Error(`A conexão caiu logo depois de conectar (${errText(e)}).`);
        if (verbose) log(`  mandar por ${w.uuid} (${w.type === 'command' ? 'sem confirmação' : 'com confirmação'}) não deu: ${errText(e)}`);
        continue;
      }
      const end = Date.now() + 2500;
      while (Date.now() < end && !buf.includes('>')) await sleep(50);
      if (buf.includes('>') || buf.trim()) {
        if (verbose) log(`  uso: responde por ${ch.notify.uuid}, recebe por ${w.uuid} (${w.type === 'command' ? 'sem confirmação' : 'com confirmação'})`);
        break;
      }
      if (verbose) log(`  por ${w.uuid} (${w.type === 'command' ? 'sem confirmação' : 'com confirmação'}): aceitou, mas não respondeu`);
      wChar = null;
    }
    if (!wChar) throw new Error('O adaptador conectou, mas não respondeu por nenhum canal. Mande este resultado.');

    let fails = 0;
    const send = async (cmd, ms = 4000) => {
      if (!elm.SAFE.test(cmd)) throw new Error(`Pedido não permitido: ${cmd}`);
      buf = '';
      try {
        await writeRaw(cmd);
        fails = 0;
      } catch (e) {
        // sinal fraco: um pedido pode falhar sem derrubar a conversa; três seguidos = caiu
        raw[cmd] = `ERRO: ${errText(e)}`;
        if (++fails >= 3) throw new Error(`A conexão caiu no meio da conversa (${errText(e)}). O sinal está no limite.`);
        return '';
      }
      const end = Date.now() + ms;
      while (Date.now() < end && !buf.includes('>')) await sleep(50);
      const out = buf.replace(new RegExp('^' + cmd + '\\s*', 'i'), '');
      raw[cmd] = out.trim();
      return out;
    };

    try {
      await send('ATZ', 3000);
      for (const c of ['ATE0', 'ATL0', 'ATS1', 'ATH0', 'ATSP0']) await send(c, 1500);
      const info = { name, address };
      info.adapter = elm.lines(await send('ATI', 1500)).join(' ') || null;
      info.battery = elm.voltage(await send('ATRV', 1500));
      // Primeiro pedido ao carro: o adaptador procura o protocolo (pode levar uns segundos)
      const first = await send('0100', 15000);
      info.ecu = !elm.noAnswer(first);
      if (info.ecu) {
        info.protocol = elm.protocol(await send('ATDPN', 1500));
        const sup = { '00': first };
        for (const p of ['20', '40', '60', '80', 'A0']) {
          if (!elm.supported(sup).includes(p)) break;
          sup[p] = await send('01' + p, 4000);
        }
        info.pids = elm.supported(sup);
        const has = (p) => info.pids.includes(p);
        info.mil = elm.mil(await send('0101'));
        const can = info.protocol?.can ?? true;
        info.stored = elm.dtcs(await send('03', 6000), '03', can);
        info.pending = elm.dtcs(await send('07', 6000), '07', can);
        if (can) info.permanent = elm.dtcs(await send('0A', 6000), '0A', can);
        if (has('05')) info.coolant = elm.coolant(await send('0105'));
        if (has('31')) info.sinceClear = elm.distance(await send('0131'), '31');
        if (has('21')) info.withMil = elm.distance(await send('0121'), '21');
        if (has('A6')) info.odometer = elm.distance(await send('01A6'), 'A6');
        // tensão de novo: com o motor ligado o alternador sobe para 13,8–14,6 V
        info.battery2 = elm.voltage(await send('ATRV', 1500));
      }
      return { ok: true, info, raw };
    } finally {
      await nChar.StopNotify().catch(() => undefined);
      await device.Disconnect().catch(() => undefined);
    }
  } finally {
    // sempre solta o adaptador, mesmo se caiu no meio (senão a próxima tentativa herda a conexão quebrada)
    if (device) await device.Disconnect().catch(() => undefined);
    bus.disconnect();
  }
}

function report({ info, raw }) {
  log('');
  log('== Adaptador ==');
  log(`${info.name} (${info.address}) · ${info.adapter ?? 'versão não informada'}`);
  log(`Bateria (no conector): ${info.battery != null ? `${fmt(info.battery)} V` : 'não informou'}`);
  log('');
  log('== Carro ==');
  if (!info.ecu) {
    log('O carro não respondeu. Ligue a ignição (painel aceso) ou o motor e rode de novo.');
  } else {
    log(`Protocolo: ${info.protocol ? `${info.protocol.id} · ${info.protocol.name}` : '?'}`);
    log(`Luz de defeito: ${info.mil ? (info.mil.on ? `ACESA · ${info.mil.count} código(s)` : `apagada · ${info.mil.count} código(s)`) : '?'}`);
    log(`Códigos guardados: ${info.stored.length ? info.stored.join(', ') : 'nenhum'}`);
    log(`Códigos pendentes: ${info.pending.length ? info.pending.join(', ') : 'nenhum'}`);
    if (info.permanent) log(`Códigos permanentes: ${info.permanent.length ? info.permanent.join(', ') : 'nenhum'}`);
    log(`Temperatura do motor: ${info.coolant != null ? `${info.coolant} °C` : 'não informou'}`);
    log(`Km desde que os códigos foram apagados: ${info.sinceClear != null ? `${info.sinceClear.toLocaleString('pt-BR')} km` : 'não informa'}`);
    log(`Km rodados com a luz acesa: ${info.withMil != null ? `${info.withMil.toLocaleString('pt-BR')} km` : 'não informa'}`);
    log(`Hodômetro: ${info.odometer != null ? `${info.odometer.toLocaleString('pt-BR')} km` : 'não informa pelo padrão (01A6)'}`);
    if (info.battery2 != null) log(`Bateria no fim: ${fmt(info.battery2)} V${info.battery2 >= 13.4 ? ' (motor ligado, alternador carregando)' : ''}`);
    log(`Informações que o carro dá (PIDs): ${info.pids.join(' ')}`);
  }
  log('');
  log('== Respostas cruas (para o Claude) ==');
  for (const [k, v] of Object.entries(raw)) log(`${k.padEnd(5)} ${v.replace(/\s*[\r\n]+\s*/g, ' | ')}`);
  log('');
  log('Só leitura: nada foi apagado nem mudado no carro.');
}

/** A conexão caiu (sinal fraco): vale recomeçar do zero */
export const dropped = (e) => /caiu|not connected|le-connection|ATT error|disconnected|In Progress/i.test(String(e?.message ?? e));

if (process.argv[2] === '--teste') {
  const mac = process.argv[3] && /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/i.test(process.argv[3]) ? process.argv[3] : null;
  const TRIES = 4;
  (async () => {
    for (let i = 1; ; i++) {
      try {
        report(await session(mac, { verbose: true }));
        if (i > 1) log(`(funcionou na rodada ${i} de ${TRIES})`);
        return;
      } catch (e) {
        if (i < TRIES && dropped(e)) {
          log(`  ${e.message ?? e}`);
          log(`↻ Recomeçando do zero (rodada ${i + 1} de ${TRIES})…`);
          await sleep(2500);
          continue;
        }
        console.error(`✗ ${e.message ?? e}`);
        if (dropped(e)) console.error(`  Caiu nas ${TRIES} rodadas: o sinal entre o servidor e o carro está fraco demais.`);
        if (/AccessDenied|not allowed/i.test(String(e.message))) console.error('  Rode com sudo.');
        process.exit(1);
      }
    }
  })();
}
