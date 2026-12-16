// Leitura do adaptador OBD2 (ELM327) mandada pelo app Luna do tablet (“ponte do carro”).
// O tablet só conversa com o adaptador e manda as respostas cruas; quem entende é o servidor.
// Só LEITURA: o tablet e o servidor recusam qualquer pedido fora da lista (nunca o modo 04, apagar códigos).
// Mesma lógica de scripts/obd-elm.mjs (testada em tests/obd.test.ts).

/** Pedidos permitidos. Qualquer outro é recusado. */
export const OBD_SAFE = /^(AT(Z|E0|L0|S1|H0|SP0|I|RV|DPN|AT1|ST[0-9A-F]{2})|01[0-9A-F]{2}|03|07|0A)$/;

export interface CarObdReading {
  at: string;
  /** Nome do adaptador no Bluetooth (ex.: OBDII) e versão (ATI) */
  name: string | null;
  adapter: string | null;
  /** Sinal Bluetooth no tablet (dBm) */
  rssi: number | null;
  /** Tensão no conector (bateria) no começo e no fim da leitura */
  battery: number | null;
  batteryEnd: number | null;
  /** O carro respondeu (ignição ligada) */
  ecu: boolean;
  /** Motor ligado (alternador carregando: ≥ 13,3 V) */
  running: boolean;
  protocol: string | null;
  mil: { on: boolean; count: number } | null;
  stored: string[];
  pending: string[];
  permanent: string[];
  coolant: number | null;
  sinceClear: number | null;
  withMil: number | null;
  odometer: number | null;
  /** Nível do tanque (0–100 %), se o carro informa (PID 2F) */
  fuel: number | null;
  /** O carro diz se informa o nível do tanque: true/false; null = não deu para saber */
  fuelSupported: boolean | null;
  /** Informações (PIDs do modo 01) que o carro diz suportar, ex.: ["05","0D","2F"] */
  pids: string[] | null;
}

export function lines(raw: string) {
  return String(raw)
    .replace(/>/g, '')
    .split(/[\r\n]+/)
    .map((l) => l.trim())
    .filter((l) => l && !/^SEARCHING/i.test(l) && !/^BUS INIT/i.test(l));
}

export function noAnswer(raw: string) {
  return /NO DATA|UNABLE TO CONNECT|CAN ERROR|BUS ERROR|STOPPED|ERROR|^\?$/im.test(String(raw)) || lines(raw).length === 0;
}

export function voltage(raw: string) {
  const m = String(raw).match(/(\d{1,2}[.,]\d)\s*V/i);
  const v = m ? Number(m[1]!.replace(',', '.')) : null;
  return v != null && v > 3 && v < 30 ? v : null;
}

const hex = (s: string) => (s.replace(/\s+/g, '').match(/../g) ?? []).map((b) => parseInt(b, 16));

export function frames(raw: string) {
  const ls = lines(raw).filter((l) => /^[0-9A-F:\s]+$/i.test(l));
  const out: number[][] = [];
  let multi: number[] | null = null;
  for (const l of ls) {
    const m = l.match(/^([0-9A-F]):\s*(.*)$/i);
    if (m) {
      if (m[1] === '0' || !multi) {
        multi = [];
        out.push(multi);
      }
      multi.push(...hex(m[2]!));
    } else if (/^[0-9A-F]{3}$/i.test(l.replace(/\s/g, ''))) {
      multi = null;
    } else {
      multi = null;
      out.push(hex(l));
    }
  }
  return out.filter((f) => f.length && f.every((b) => Number.isFinite(b)));
}

export function pidData(raw: string, pid: string) {
  const p = parseInt(pid, 16);
  for (const f of frames(raw)) {
    const i = f.findIndex((b, k) => b === 0x41 && f[k + 1] === p);
    if (i >= 0) return f.slice(i + 2);
  }
  return null;
}

export function mil(raw: string) {
  const d = pidData(raw, '01');
  if (!d || !d.length) return null;
  return { on: !!(d[0]! & 0x80), count: d[0]! & 0x7f };
}

export function dtc(a: number, b: number) {
  const letter = 'PCBU'[a >> 6];
  return `${letter}${(a >> 4) & 3}${(a & 0xf).toString(16)}${(b >> 4).toString(16)}${(b & 0xf).toString(16)}`.toUpperCase();
}

export function dtcs(raw: string, mode = '03', can = true) {
  const head = 0x40 + parseInt(mode, 16);
  const out: string[] = [];
  for (const f of frames(raw)) {
    const i = f.indexOf(head);
    if (i < 0) continue;
    let d = f.slice(i + 1);
    if (can) {
      const n = d[0] ?? 0;
      d = d.slice(1, 1 + n * 2);
    }
    for (let k = 0; k + 1 < d.length; k += 2) if (d[k] || d[k + 1]) out.push(dtc(d[k]!, d[k + 1]!));
  }
  return [...new Set(out)];
}

const PROTOCOLS: Record<string, string> = { 1: 'J1850 PWM', 2: 'J1850 VPW', 3: 'ISO 9141-2', 4: 'KWP2000 (5 baud)', 5: 'KWP2000 (rápido)', 6: 'CAN 11 bit 500 kbps', 7: 'CAN 29 bit 500 kbps', 8: 'CAN 11 bit 250 kbps', 9: 'CAN 29 bit 250 kbps', A: 'J1939', B: 'CAN usuário 1', C: 'CAN usuário 2' };
export function protocol(raw: string) {
  const m = lines(raw).join(' ').match(/A?([0-9A-C])\b/i);
  if (!m) return null;
  const n = m[1]!.toUpperCase();
  return { id: n, name: PROTOCOLS[n] ?? `protocolo ${n}`, can: /[6-9BC]/.test(n) };
}

export function distance(raw: string, pid: string) {
  const d = pidData(raw, pid);
  if (!d) return null;
  if (pid === 'A6') return d.length >= 4 ? Math.round((d[0]! * 2 ** 24 + d[1]! * 2 ** 16 + d[2]! * 256 + d[3]!) / 10) : null;
  return d.length >= 2 ? d[0]! * 256 + d[1]! : null;
}

export function coolant(raw: string) {
  const d = pidData(raw, '05');
  return d && d.length ? d[0]! - 40 : null;
}

/** Nível do tanque: A × 100 / 255 */
export function fuelLevel(raw: string) {
  const d = pidData(raw, '2F');
  return d && d.length ? Math.round((d[0]! * 1000) / 255) / 10 : null;
}

/** Resposta de 0100/0120/0140… (mapa de bits) → PIDs suportados, ex.: base 0x20 → "21".."40" */
export function supportedPids(raw: string, base: number) {
  const d = pidData(raw, base.toString(16).padStart(2, '0').toUpperCase());
  if (!d || d.length < 4) return null;
  const out: string[] = [];
  for (let i = 0; i < 32; i++) if (d[i >> 3]! & (0x80 >> (i & 7))) out.push((base + i + 1).toString(16).padStart(2, '0').toUpperCase());
  return out;
}

const RUNNING_V = 13.3;

/** Respostas cruas (na ordem em que o tablet perguntou) → leitura. Pedidos fora da lista são ignorados. */
export function parseObd(answers: { cmd: string; out: string }[], meta: { name?: string | null; rssi?: number | null } = {}, at = new Date()): CarObdReading {
  const ok = answers.filter((a) => OBD_SAFE.test(a.cmd));
  const first = (cmd: string) => ok.find((a) => a.cmd === cmd)?.out ?? null;
  const volts = ok.filter((a) => a.cmd === 'ATRV').map((a) => voltage(a.out));
  const battery = volts[0] ?? null;
  const batteryEnd = volts.length > 1 ? (volts[volts.length - 1] ?? null) : null;
  const r0100 = first('0100');
  const ecu = r0100 != null && !noAnswer(r0100) && pidData(r0100, '00') != null;
  const proto = first('ATDPN') != null ? protocol(first('ATDPN')!) : null;
  const can = proto?.can ?? true;
  const get = (cmd: string) => (ecu ? first(cmd) : null);
  const codes = (cmd: string) => (get(cmd) != null ? dtcs(get(cmd)!, cmd, can) : []);
  const dist = (pid: string) => (get('01' + pid) != null ? distance(get('01' + pid)!, pid) : null);
  const temp = get('0105') != null ? coolant(get('0105')!) : null;
  const adapter = first('ATI') != null ? lines(first('ATI')!).join(' ').slice(0, 60) || null : null;
  return {
    at: at.toISOString(),
    name: meta.name?.slice(0, 40) ?? null,
    adapter,
    rssi: meta.rssi ?? null,
    battery,
    batteryEnd,
    ecu,
    running: [battery, batteryEnd].some((v) => v != null && v >= RUNNING_V),
    protocol: proto?.name ?? null,
    mil: get('0101') != null ? mil(get('0101')!) : null,
    stored: codes('03'),
    pending: codes('07'),
    permanent: codes('0A'),
    coolant: temp != null && temp > -40 && temp < 150 ? temp : null,
    sinceClear: dist('31'),
    withMil: dist('21'),
    odometer: dist('A6'),
    ...fuelInfo(get),
  };
}

function fuelInfo(get: (cmd: string) => string | null) {
  const maps = ([['0100', 0x00], ['0120', 0x20]] as const).map(([c, b]) => (get(c) != null ? supportedPids(get(c)!, b) : null));
  const pids = maps.some((m) => m) ? maps.flatMap((m) => m ?? []) : null;
  const raw = get('012F');
  const fuel = raw != null && !noAnswer(raw) ? fuelLevel(raw) : null;
  // 2F fica na faixa 21–40: se o mapa do 0100 diz que o carro não tem essa faixa (bit 20), ele não informa o tanque
  const fuelSupported = fuel != null ? true : maps[1] ? maps[1].includes('2F') : maps[0] ? (maps[0].includes('20') ? null : false) : null;
  return { fuel, fuelSupported, pids };
}
