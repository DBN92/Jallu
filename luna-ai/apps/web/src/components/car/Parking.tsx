import { useState } from 'react';
import { Check, Copy, House, Map as MapIcon, MapPin, Navigation } from 'lucide-react';
import { api, errorMessage } from '../../services/api';
import { type CarParked, type CarStatus } from '../../stores/car';
import { Sheet, useSave } from './CarSheets';

const hm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
/** “hoje 14:12”, “ontem 19:40”, “10/12 08:05” */
export function whenText(iso: string, now = new Date()) {
  const d = new Date(iso);
  const key = (x: Date) => x.toDateString();
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  const day = key(d) === key(now) ? 'hoje' : key(d) === key(y) ? 'ontem' : `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
  return `${day} ${hm(d)}`;
}
/** “há 40 min”, “há 3 h”, “há 2 dias” */
export function agoText(iso: string, now = new Date()) {
  const m = Math.max(0, Math.round((now.getTime() - Date.parse(iso)) / 60_000));
  if (m < 1) return 'agora';
  if (m < 60) return `há ${m} min`;
  const h = Math.round(m / 60);
  return h < 48 ? `há ${h} h` : `há ${Math.round(h / 24)} dias`;
}
/** Título do cartão: “Em casa”, “A 2,3 km de casa”, “A 350 m de casa” ou “Estacionado” */
export function parkTitle(p: CarParked) {
  if (p.home) return 'Em casa';
  if (p.distM == null) return 'Estacionado';
  return p.distM < 1000 ? `A ${Math.round(p.distM / 10) * 10} m de casa` : `A ${(p.distM / 1000).toFixed(1).replace('.', ',')} km de casa`;
}

function useHere() {
  const { busy, err, run } = useSave();
  const [gps, setGps] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);
  const go = () => {
    setGps(null);
    if (!navigator.geolocation) return setGps('Este aparelho não informa a localização.');
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        void run(() => api<CarStatus>('/api/car/parked', { method: 'POST', body: { lat: pos.coords.latitude, lon: pos.coords.longitude, acc: Math.round(pos.coords.accuracy) } }), () => undefined);
      },
      (e) => {
        setLocating(false);
        setGps(e.code === 1 ? 'Sem permissão de localização. No iPhone: Ajustes › Privacidade › Serviços de Localização › Safari (ou o app) › Durante o uso.' : 'Não consegui pegar a localização agora. Tente de novo em um lugar aberto.');
      },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 },
    );
  };
  return { go, busy: busy || locating, err: gps ?? err };
}

/** Onde o carro ficou: o último local (pelo Atalho ao desconectar do carro, ou “Estacionei aqui”) */
export function ParkCard({ st, onAuto }: { st: CarStatus; onAuto: () => void }) {
  const p = st.parked ?? null;
  const here = useHere();
  const away = !!p && !p.home;
  const via = p ? (p.via === 'atalho' ? 'pelo Atalho' : 'pelo app') : '';
  return (
    <div className="cr-card">
      <div className="cr-label">
        Onde estacionei
        <button onClick={onAuto}>Automático</button>
      </div>
      <div className="cr-park">
        <span className="cr-ic2">{p?.home ? <House size={20} strokeWidth={1.8} /> : <MapPin size={20} strokeWidth={1.8} />}</span>
        <div style={{ minWidth: 0 }}>
          <b className="cr-one">{p ? parkTitle(p) : 'Sem local guardado'}</b>
          <span className="cr-one" style={{ display: 'block' }}>
            {!p ? 'Toque em “Estacionei aqui” ao parar o carro' : p.home ? `desde ${whenText(p.at)} · ${via}` : `${agoText(p.at)} · ${whenText(p.at)} · ${via}`}
          </span>
        </div>
      </div>
      {p && !p.home && p.distM == null && <p className="cr-note">Cadastre a casa em Ajustes › Localização para ver a distância.</p>}
      <div className="cr-park2">
        {away && (
          <a className="cr-btn" href={`https://maps.apple.com/?ll=${p!.lat},${p!.lon}&q=${encodeURIComponent('Carro')}`} target="_blank" rel="noreferrer">
            <MapIcon size={16} />
            Abrir no Mapas
          </a>
        )}
        <button className="cr-btn" style={away ? undefined : { gridColumn: '1 / -1' }} disabled={here.busy} onClick={here.go}>
          <Navigation size={16} />
          {here.busy ? 'Pegando o local…' : 'Estacionei aqui'}
        </button>
      </div>
      {here.err && <p className="cr-err">{here.err}</p>}
    </div>
  );
}

function CopyRow({ label, value }: { label: string; value: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setDone(true);
      setTimeout(() => setDone(false), 1500);
    } catch {
      /* sem área de transferência: o texto fica à vista para copiar à mão */
    }
  };
  return (
    <>
      <label className="cr-fl">{label}</label>
      <button className="cr-key" onClick={() => void copy()} aria-label={`Copiar ${label}`}>
        <span>{value}</span>
        {done ? <Check size={15} /> : <Copy size={15} />}
      </button>
    </>
  );
}

/** Carro › Automático pelo iPhone: chave do Atalho, passo a passo e o lembrete do banco de trás */
export function ParkAutoSheet({ st, onClose }: { st: CarStatus; onClose: () => void }) {
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const save = useSave();
  const bs = st.backSeat ?? { mode: 'auto', active: false };
  const url = `${location.origin}/api/car/parked/atalho`;
  const create = async () => {
    setBusy(true);
    setErr(null);
    try {
      setToken((await api<{ token: string }>('/api/siri/tokens', { method: 'POST', body: { name: 'Carro' } })).token);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const toggle = () => save.run(() => api<CarStatus>('/api/car/backseat', { method: 'PUT', body: { mode: bs.active ? 'off' : 'on' } }), () => undefined);
  return (
    <Sheet title="Automático pelo iPhone" onClose={onClose}>
      <p className="cr-note" style={{ marginTop: 0 }}>
        Quando o iPhone se desconecta do carro, o Atalho manda a localização para o servidor da casa. Só o último local fica guardado, e nada vai para fora.
      </p>
      <ol className="cr-steps">
        <li>
          Toque em <b>Criar chave do Atalho</b> e copie o endereço e a chave.
        </li>
        <li>
          No app <b>Atalhos</b> › Automação › <b>+</b> › <b>Bluetooth</b> (ou CarPlay) › escolha o carro › <b>Desconectar</b> › <b>Executar Imediatamente</b> › Novo Atalho em Branco.
        </li>
        <li>
          Adicione <b>Obter Localização Atual</b>.
        </li>
        <li>
          Adicione <b>Obter Conteúdo do URL</b>: cole o endereço; Método <b>POST</b>; Cabeçalhos: <code>Authorization</code> = a chave; Corpo <b>JSON</b> com dois campos Número: <code>lat</code> = Latitude e <code>lon</code> = Longitude da Localização Atual.
        </li>
      </ol>
      {location.protocol !== 'https:' && <p className="cr-hint">Você abriu pelo endereço da rede de casa. Crie a chave abrindo o app pelo endereço https, para o Atalho funcionar fora de casa.</p>}
      {token ? (
        <>
          <CopyRow label="Endereço" value={url} />
          <CopyRow label="Chave (cabeçalho Authorization)" value={`Bearer ${token}`} />
          <p className="cr-note">A chave aparece só agora. Dá para apagar em Ajustes › Siri e Atalhos.</p>
        </>
      ) : (
        <button className="cr-go" style={{ marginTop: 14 }} disabled={busy} onClick={() => void create()}>
          {busy ? 'Criando…' : 'Criar chave do Atalho'}
        </button>
      )}
      {err && <p className="cr-err">{err}</p>}
      <button className={`cr-full${bs.active ? ' on' : ''}`} style={{ marginTop: 14 }} disabled={save.busy} onClick={() => void toggle()} aria-pressed={bs.active}>
        <span className="cr-box">{bs.active ? '✓' : ''}</span>
        <span>
          <b>Lembrar do banco de trás</b>
          <small>
            Ao desconectar do carro, aviso “Conferiu o banco de trás?”.{' '}
            {bs.mode === 'auto' ? (bs.active ? 'Ligou sozinho quando a Luiza nasceu.' : 'Liga sozinho quando a Luiza nascer.') : bs.active ? 'Ligado.' : 'Desligado.'}
          </small>
        </span>
      </button>
      {save.err && <p className="cr-err">{save.err}</p>}
    </Sheet>
  );
}
