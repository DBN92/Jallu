import { AlertTriangle, BatteryCharging, Route, Thermometer } from 'lucide-react';
import { kmText, type CarObd, type CarStatus } from '../../stores/car';

const volts = (v: number) => `${v.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}`;
const hm = (iso: string) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

/** “há 4 min”, “há 2 h”, “ontem, 07:42”, “12/12, 07:42” */
export function agoText(iso: string, now = Date.now()) {
  const min = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (min < 1) return 'agora';
  if (min < 60) return `há ${min} min`;
  if (min < 6 * 60) return `há ${Math.round(min / 60)} h`;
  const d = new Date(iso);
  const today = new Date(now);
  const yest = new Date(now - 86_400_000);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  return same(d, today) ? `hoje, ${hm(iso)}` : same(d, yest) ? `ontem, ${hm(iso)}` : `${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}, ${hm(iso)}`;
}

/** Bateria parada: 12,6 V = cheia, 12,0 V = fraca (barra de 11,8 a 12,7) */
export function batteryLevel(v: number, running: boolean) {
  if (running) return { pct: 100, cls: '', text: 'motor ligado' };
  const pct = Math.max(4, Math.min(100, Math.round(((v - 11.8) / 0.9) * 100)));
  if (v < 12.0) return { pct, cls: 'late', text: 'fraca · carro desligado' };
  if (v < 12.3) return { pct, cls: 'warn', text: 'baixa · carro desligado' };
  return { pct, cls: '', text: 'boa · carro desligado' };
}

/** Diagnóstico do carro lido pelo adaptador OBD2 (ponte do carro no tablet). Só aparece depois da 1ª leitura. */
export function ObdCard({ st }: { st: CarStatus }) {
  const o = st.obd;
  if (!o?.last) return null;
  const last: CarObd = o.last;
  const full = o.lastFull;
  const bat = last.battery != null ? batteryLevel(last.battery, last.running) : null;
  const codes = full ? [...new Set([...full.stored, ...full.pending, ...full.permanent])] : [];
  const milOn = !!full?.mil?.on;
  return (
    <div className="cr-card" style={milOn || codes.length || o.low ? { borderColor: 'rgba(251,191,36,.35)' } : undefined}>
      <div className="cr-label">
        Diagnóstico <i>lido {agoText(last.at)} · ponte do tablet</i>
      </div>
      <div className="cr-obd">
        <div className="cr-met">
          <small>Bateria</small>
          <b>
            {last.battery != null ? volts(last.battery) : '—'}
            <em>V</em>
          </b>
          {bat && (
            <span className={`cr-bar ${bat.cls}`}>
              <i style={{ width: `${bat.pct}%` }} />
            </span>
          )}
          <span>{bat ? (o.low ? 'fraca · carregue ou ande com o carro' : bat.text) : 'não informou'}</span>
        </div>
        <div className="cr-met">
          <small>Luz de defeito</small>
          <b className={`cr-obd-mil ${full ? (milOn ? 'late' : codes.length ? 'warn' : 'ok') : ''}`}>{full ? (milOn ? 'Acesa' : 'Apagada') : '—'}</b>
          <span>{full ? (codes.length ? `${codes.length} código${codes.length > 1 ? 's' : ''}` : 'nenhum código') : 'ligue o carro na garagem'}</span>
        </div>
      </div>
      {codes.length > 0 && (
        <div className="cr-row">
          <span className={`cr-ic ${milOn ? 'late' : 'warn'}`}>
            <AlertTriangle size={16} strokeWidth={1.8} />
          </span>
          <span style={{ minWidth: 0 }}>
            <p>{codes.join(', ')}</p>
            <small>pergunte à Luna o que significa · leve a uma oficina</small>
          </span>
          <b className={milOn ? 'late' : 'warn'}>{full!.pending.length && !full!.stored.length ? 'pendente' : 'guardado'}</b>
        </div>
      )}
      {full?.coolant != null && (
        <div className="cr-row">
          <span className="cr-ic">
            <Thermometer size={16} strokeWidth={1.8} />
          </span>
          <span style={{ minWidth: 0 }}>
            <p>Motor</p>
            <small>na última vez ligado ({agoText(full.at)})</small>
          </span>
          <b>{full.coolant} °C</b>
        </div>
      )}
      {full?.sinceClear != null && (
        <div className="cr-row">
          <span className="cr-ic">
            <Route size={16} strokeWidth={1.8} />
          </span>
          <span style={{ minWidth: 0 }}>
            <p>Rodado sem apagar códigos</p>
            <small>informado pelo carro</small>
          </span>
          <b>{kmText(full.sinceClear)}</b>
        </div>
      )}
      {full?.batteryEnd != null && full.running && (
        <div className="cr-row">
          <span className="cr-ic">
            <BatteryCharging size={16} strokeWidth={1.8} />
          </span>
          <span style={{ minWidth: 0 }}>
            <p>Bateria com o motor ligado</p>
            <small>{full.batteryEnd >= 13.6 ? 'alternador carregando' : 'carga baixa do alternador'}</small>
          </span>
          <b className={full.batteryEnd >= 13.6 ? '' : 'warn'}>{volts(full.batteryEnd)} V</b>
        </div>
      )}
    </div>
  );
}
