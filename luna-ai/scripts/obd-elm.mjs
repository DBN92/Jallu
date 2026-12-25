// Protocolo do adaptador OBD2 (ELM327 e cópias): monta os pedidos e entende as respostas.
// Só LEITURA: nunca mandamos o modo 04 (apagar códigos) nem nada que mude o carro.
// Funções puras, testadas em apps/api/tests/obd.test.ts.

/** Pedidos que podemos mandar. Qualquer outro é recusado (proteção contra apagar códigos por engano). */
export const SAFE = /^(AT(Z|E0|L0|S1|H0|SP0|I|RV|DPN|AT1|ST[0-9A-F]{2})|01[0-9A-F]{2}|03|07|0A)$/;

/** Texto da resposta → linhas úteis (sem eco, sem “SEARCHING...”, sem o “>” do fim) */
export function lines(raw) {
  return String(raw)
    .replace(/>/g, '')
    .split(/[\r\n]+/)
    .map((l) => l.trim())
    .filter((l) => l && !/^SEARCHING/i.test(l) && !/^BUS INIT/i.test(l));
}

/** O carro não respondeu (ignição desligada, pedido não suportado…) */
export function noAnswer(raw) {
  return /NO DATA|UNABLE TO CONNECT|CAN ERROR|BUS ERROR|STOPPED|ERROR|^\?$/im.test(String(raw)) || lines(raw).length === 0;
}

/** "12.6V" → 12.6 */
export function voltage(raw) {
  const m = String(raw).match(/(\d{1,2}[.,]\d)\s*V/i);
  const v = m ? Number(m[1].replace(',', '.')) : null;
  return v != null && v > 3 && v < 30 ? v : null;
}

const hex = (s) => (s.replace(/\s+/g, '').match(/../g) ?? []).map((b) => parseInt(b, 16));

/**
 * Respostas em bytes, uma por unidade do carro que respondeu. Junta mensagens longas do CAN, que vêm
 * numeradas (“0: 43 04 …”, “1: …”) depois de uma linha com o tamanho.
 */
export function frames(raw) {
  const ls = lines(raw).filter((l) => /^[0-9A-F:\s]+$/i.test(l));
  const out = [];
  let multi = null;
  for (const l of ls) {
    const m = l.match(/^([0-9A-F]):\s*(.*)$/i);
    if (m) {
      if (m[1] === '0' || !multi) {
        multi = [];
        out.push(multi);
      }
      multi.push(...hex(m[2]));
    } else if (/^[0-9A-F]{3}$/i.test(l.replace(/\s/g, ''))) {
      multi = null; // linha com o tamanho da mensagem longa
    } else {
      multi = null;
      out.push(hex(l));
    }
  }
  return out.filter((f) => f.length && f.every((b) => Number.isFinite(b)));
}

/** Resposta do modo 01 para um PID: os bytes de dados (sem “41 PID”), da primeira unidade que respondeu */
export function pidData(raw, pid) {
  const p = parseInt(pid, 16);
  for (const f of frames(raw)) {
    const i = f.findIndex((b, k) => b === 0x41 && f[k + 1] === p);
    if (i >= 0) return f.slice(i + 2);
  }
  return null;
}

/** PIDs que o carro informa, a partir das respostas de 0100, 0120, 0140… */
export function supported(answers) {
  const out = [];
  for (const [pid, raw] of Object.entries(answers)) {
    const d = pidData(raw, pid);
    if (!d || d.length < 4) continue;
    const base = parseInt(pid, 16);
    for (let i = 0; i < 32; i++) if (d[i >> 3] & (0x80 >> (i & 7))) out.push(base + i + 1);
  }
  return [...new Set(out)].sort((a, b) => a - b).map((n) => n.toString(16).toUpperCase().padStart(2, '0'));
}

/** 0101: luz de defeito acesa e quantos códigos */
export function mil(raw) {
  const d = pidData(raw, '01');
  if (!d || !d.length) return null;
  return { on: !!(d[0] & 0x80), count: d[0] & 0x7f };
}

/** Dois bytes → “P0301” */
export function dtc(a, b) {
  const letter = 'PCBU'[a >> 6];
  return `${letter}${(a >> 4) & 3}${(a & 0xf).toString(16)}${(b >> 4).toString(16)}${(b & 0xf).toString(16)}`.toUpperCase();
}

/**
 * Códigos de defeito (modo 03 guardados, 07 pendentes, 0A permanentes). No CAN o primeiro byte depois
 * de 43/47/4A é a quantidade; nos protocolos antigos vêm de 3 em 3, completando com 0000.
 */
export function dtcs(raw, mode = '03', can = true) {
  const head = 0x40 + parseInt(mode, 16);
  const out = [];
  for (const f of frames(raw)) {
    const i = f.indexOf(head);
    if (i < 0) continue;
    let d = f.slice(i + 1);
    if (can) {
      const n = d[0] ?? 0;
      d = d.slice(1, 1 + n * 2);
    }
    for (let k = 0; k + 1 < d.length; k += 2) if (d[k] || d[k + 1]) out.push(dtc(d[k], d[k + 1]));
  }
  return [...new Set(out)];
}

/** Protocolo (ATDPN): “A6” = automático escolheu o 6. 6 a 9 são CAN. */
export function protocol(raw) {
  const m = lines(raw).join(' ').match(/A?([0-9A-C])\b/i);
  if (!m) return null;
  const n = m[1].toUpperCase();
  const names = { 1: 'J1850 PWM', 2: 'J1850 VPW', 3: 'ISO 9141-2', 4: 'KWP2000 (5 baud)', 5: 'KWP2000 (rápido)', 6: 'CAN 11 bit 500 kbps', 7: 'CAN 29 bit 500 kbps', 8: 'CAN 11 bit 250 kbps', 9: 'CAN 29 bit 250 kbps', A: 'J1939', B: 'CAN usuário 1', C: 'CAN usuário 2' };
  return { id: n, name: names[n] ?? `protocolo ${n}`, can: /[6-9BC]/.test(n) };
}

/** Km: 0131 (desde que os códigos foram apagados), 0121 (com a luz acesa), 01A6 (hodômetro, poucos carros) */
export function distance(raw, pid) {
  const d = pidData(raw, pid);
  if (!d) return null;
  if (pid === 'A6') return d.length >= 4 ? Math.round(((d[0] * 2 ** 24 + d[1] * 2 ** 16 + d[2] * 256 + d[3]) / 10)) : null;
  return d.length >= 2 ? d[0] * 256 + d[1] : null;
}

/** 0105: temperatura do motor (°C) — só com o motor ligado */
export function coolant(raw) {
  const d = pidData(raw, '05');
  return d && d.length ? d[0] - 40 : null;
}
