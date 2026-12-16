import { useEffect, useState } from 'react';
import { Bluetooth } from 'lucide-react';
import { api, errorMessage } from '../services/api';
import { nativeApp, nativeObd, type NativeObd } from '../lib/native';
import { Banner, Toggle } from './ui';

const EVERY = [5, 10, 30];
const hm = (ms: number) => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
const volts = (v: number) => v.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** “OBDII · carro na garagem” + detalhe da última leitura */
export function obdLine(o: NativeObd, now = Date.now()) {
  const busy: Record<string, string> = { procurando: 'Procurando o adaptador…', conectando: 'Conectando…', lendo: 'Lendo o carro…', enviando: 'Mandando para a Luna…' };
  if (busy[o.state]) return { title: busy[o.state]!, sub: o.last ? `última leitura ${hm(o.last.at)}` : 'primeira leitura', tone: 'busy' as const };
  if (!o.last) return { title: 'Ainda sem leitura', sub: o.next ? `primeira em ${Math.max(1, Math.round((o.next - now) / 60_000))} min` : 'toque em Ler agora', tone: 'idle' as const };
  const l = o.last;
  const parts = [`última leitura ${hm(l.at)}${l.battery != null ? ` (bateria ${volts(l.battery)} V)` : ''}`];
  if (o.next && o.next > now) parts.push(`próxima em ${Math.max(1, Math.round((o.next - now) / 60_000))} min`);
  if (l.rssi != null) parts.push(l.rssi > -80 ? 'sinal bom' : l.rssi > -90 ? 'sinal fraco' : 'sinal no limite');
  if (!l.ok) return { title: l.msg, sub: parts.join(' · '), tone: 'bad' as const };
  return { title: `${l.name ?? 'OBDII'} · ${l.ecu ? 'carro ligado, leitura completa' : 'carro na garagem'}`, sub: parts.join(' · '), tone: 'ok' as const };
}

/** Configurações › Ponte do carro (só dentro do app Luna do tablet, versão 1.0.33 em diante). */
export function CarBridgeSettings() {
  const bridge = nativeApp();
  const [o, setO] = useState<NativeObd | null>(nativeObd());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const t = setInterval(() => setO(nativeObd()), 1500);
    return () => clearInterval(t);
  }, []);
  if (!bridge?.setObd || !o) return null;

  const refresh = () => setTimeout(() => setO(nativeObd()), 300);
  const toggle = async (on: boolean) => {
    setError(null);
    if (on && !o.token) {
      setBusy(true);
      try {
        // mesmo token próprio do tablet do “Oi, Luna” (só manda comandos e leituras), guardado só no app
        const r = await api<{ token: string }>('/api/siri/tokens', { body: { name: 'Tablet Android' } });
        bridge.setToken(r.token);
      } catch (e) {
        setError(errorMessage(e));
        setBusy(false);
        return;
      }
      setBusy(false);
    }
    bridge.setObd!(on, o.every || 10);
    refresh();
  };
  const line = obdLine(o);
  const toneBg = { ok: 'rgba(52,211,153,.12)', bad: 'rgba(248,113,113,.12)', busy: 'rgba(125,211,252,.1)', idle: 'rgba(255,255,255,.06)' }[line.tone];
  const toneFg = { ok: '#6ee7b7', bad: '#fca5a5', busy: '#a5f3fc', idle: 'rgba(224,242,254,.6)' }[line.tone];

  return (
    <div className="divide-y divide-white/5">
      {error && <Banner onClose={() => setError(null)}>{error}</Banner>}
      <div className="flex items-center justify-between gap-4 px-4 py-3">
        <div className="min-w-0">
          <p className="text-sm">Ler o carro por este tablet</p>
          <p className="mt-0.5 text-xs text-white/40">Quando o carro está na garagem, o tablet conecta no adaptador OBDII, lê e manda para a Luna. Funciona com a tela apagada. Só leitura.</p>
        </div>
        <Toggle label="Ponte do carro" checked={o.on} disabled={busy || !o.ble} onChange={(v) => void toggle(v)} />
      </div>
      {!o.ble ? (
        <p className="px-4 py-3 text-xs text-white/40">Este aparelho não tem Bluetooth de baixo consumo (BLE).</p>
      ) : !o.on ? (
        <p className="px-4 py-3 text-xs text-white/40">Na primeira vez o Android pede para permitir “Dispositivos próximos” (Bluetooth).</p>
      ) : (
        <>
          {!o.perms || !o.bleOn ? (
            <div className="flex items-center justify-between gap-4 px-4 py-3">
              <div className="min-w-0">
                <p className="text-sm">{!o.perms ? 'Falta permitir “Dispositivos próximos”' : 'O Bluetooth do tablet está desligado'}</p>
                <p className="mt-0.5 text-xs text-white/40">Sem isso o tablet não encontra o adaptador.</p>
              </div>
              <button className="m-chip" style={{ padding: '7px 12px', fontSize: 13 }} onClick={() => { bridge.obdPermit?.(); refresh(); }}>
                {!o.perms ? 'Permitir' : 'Ligar'}
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-3 px-4 py-3">
              <span style={{ width: 36, height: 36, borderRadius: 11, display: 'grid', placeItems: 'center', background: toneBg, color: toneFg, flex: 'none' }}>
                <Bluetooth size={18} strokeWidth={1.8} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm">{line.title}</p>
                <p className="mt-0.5 truncate text-xs text-white/40">{line.sub}</p>
              </div>
              <button className="m-chip" style={{ padding: '7px 12px', fontSize: 13 }} disabled={line.tone === 'busy'} onClick={() => { bridge.obdNow?.(); refresh(); }}>
                Ler agora
              </button>
            </div>
          )}
          <div className="flex items-center justify-between gap-4 px-4 py-3">
            <div className="min-w-0">
              <p className="text-sm">Ler a cada</p>
              <p className="mt-0.5 text-xs text-white/40">com o carro ligado, lê tudo na hora</p>
            </div>
            <div className="flex gap-1.5">
              {EVERY.map((m) => (
                <button key={m} className={`m-chip ${o.every === m ? 'act' : ''}`} style={{ padding: '6px 10px', fontSize: 13 }} onClick={() => { bridge.setObd!(true, m); refresh(); }}>
                  {m} min
                </button>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
