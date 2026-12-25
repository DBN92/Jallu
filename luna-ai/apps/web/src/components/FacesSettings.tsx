import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { api, errorMessage } from '../services/api';
import { Toggle } from './ui';

type Person = { id: string; name: string | null; photos: number; cover: string | null };
type Status = {
  enabled: boolean;
  runNow: boolean;
  state: 'off' | 'unavailable' | 'downloading' | 'waiting' | 'reading' | 'paused' | 'done' | 'error';
  detail: string;
  done: number;
  total: number;
  faces: number;
  night: { from: number; to: number };
  people: Person[];
  unknown: Person[];
};
type Detail = { id: string; name: string | null; hidden: boolean; photos: number; sample: { faceId: string; photoId: string }[] };

const STATE: Record<Status['state'], string> = {
  off: 'Desligado',
  unavailable: 'Indisponível neste servidor',
  downloading: 'Baixando os modelos…',
  waiting: 'Aguardando a madrugada',
  reading: 'Lendo as fotos agora',
  paused: 'Pausado (servidor ocupado)',
  done: 'Todas as fotos lidas',
  error: 'Erro',
};
const SHORTCUTS = ['Esposa', 'Mãe', 'Pai', 'Sogra', 'Vó', 'Vô'];

const n = (v: number) => v.toLocaleString('pt-BR');
const crop = (faceId: string) => `/api/faces/faces/${faceId}/crop`;

function Face({ p, onOpen, unknown }: { p: Person; onOpen: () => void; unknown?: boolean }) {
  return (
    <button onClick={onOpen} className="flex flex-col items-center gap-1 text-center">
      <span className={`block h-[72px] w-[72px] overflow-hidden rounded-full border-2 bg-white/5 ${unknown ? 'border-dashed border-amber-300/80' : 'border-sky-300/40'}`}>
        {p.cover && <img src={crop(p.cover)} alt="" loading="lazy" className="h-full w-full object-cover" />}
      </span>
      <b className={`text-[13px] ${unknown ? 'text-amber-200' : 'text-white'}`}>{p.name ?? 'Sem nome'}</b>
      <span className="text-[11px] text-white/50">{n(p.photos)} fotos</span>
    </button>
  );
}

/**
 * Ajustes › Rostos: a Luna lê as fotos de madrugada, junta os rostos parecidos e a pessoa dá nome
 * a cada um (“Esposa”, “Luiza”). Depois é só pedir “fotos da minha esposa”. Tudo fica no servidor.
 */
export function FacesSettings({ isAdmin }: { isAdmin: boolean }) {
  const [st, setSt] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Detail | null>(null);
  const load = () => api<Status>('/api/faces').then(setSt, (e) => setError(errorMessage(e)));
  useEffect(() => {
    void load();
  }, []);
  // Enquanto lê, atualiza o progresso de tempos em tempos
  useEffect(() => {
    if (!st || !['reading', 'downloading'].includes(st.state)) return;
    const t = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(t);
  }, [st?.state]); // eslint-disable-line react-hooks/exhaustive-deps

  const setOptions = async (o: { enabled?: boolean; runNow?: boolean }) => {
    setError(null);
    try {
      setSt(await api<Status>('/api/faces/options', { method: 'PUT', body: o }));
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const openPerson = async (id: string) => {
    try {
      setOpen(await api<Detail>(`/api/faces/people/${id}`));
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  if (!st) return <p className="p-4 text-sm text-white/50">{error ?? 'Carregando…'}</p>;
  const pct = st.total ? Math.floor((st.done / st.total) * 100) : 0;
  return (
    <div className="space-y-4 p-4 text-sm">
      <p className="text-xs text-white/50">
        A Luna reconhece as pessoas nas suas fotos para você pedir “fotos da minha esposa” ou “fotos da Luiza em 2025”. Tudo fica no seu servidor: nenhuma foto nem rosto vai para a nuvem. A leitura roda de madrugada ({st.night.from}h–{st.night.to}h), uma foto por vez, e pausa se o servidor estiver ocupado.
      </p>

      <div className="space-y-3 rounded-xl border border-white/10 p-3">
        <div className="flex items-center justify-between gap-3">
          <span className="font-semibold text-white">Reconhecer rostos</span>
          <Toggle label="Reconhecer rostos" checked={st.enabled} disabled={!isAdmin} onChange={(v) => void setOptions({ enabled: v })} />
        </div>
        {st.enabled && (
          <>
            <div className="flex items-baseline justify-between text-white/80">
              <span>
                {n(st.done)} de {n(st.total)} fotos
              </span>
              <span className="text-white/50">{pct}%</span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-white/10">
              <i className="block h-full rounded-full bg-gradient-to-r from-sky-400 to-cyan-200 transition-[width] duration-700" style={{ width: `${pct}%` }} />
            </div>
            <p className={`text-xs ${st.state === 'error' || st.state === 'unavailable' ? 'text-rose-300' : 'text-white/55'}`}>{st.detail || STATE[st.state]}</p>
            {isAdmin && st.done < st.total && (
              <button className="w-full rounded-xl border border-sky-300/40 py-2 text-sky-100 disabled:opacity-50" disabled={st.runNow} onClick={() => void setOptions({ runNow: true })}>
                {st.runNow ? 'Lendo agora (até terminar)…' : 'Ler agora, sem esperar a madrugada'}
              </button>
            )}
          </>
        )}
      </div>

      {st.people.length > 0 && (
        <div>
          <p className="mb-2 text-[11px] font-semibold tracking-[0.15em] text-white/45 uppercase">Com nome</p>
          <div className="grid grid-cols-3 gap-3 sm:grid-cols-5">
            {st.people.map((p) => (
              <Face key={p.id} p={p} onOpen={() => void openPerson(p.id)} />
            ))}
          </div>
        </div>
      )}
      {st.unknown.length > 0 && (
        <div>
          <p className="mb-2 text-[11px] font-semibold tracking-[0.15em] text-white/45 uppercase">Quem é? · toque para dar nome</p>
          <div className="grid grid-cols-3 gap-3 sm:grid-cols-5">
            {st.unknown.map((p) => (
              <Face key={p.id} p={p} unknown onOpen={() => void openPerson(p.id)} />
            ))}
          </div>
        </div>
      )}
      {st.enabled && !st.people.length && !st.unknown.length && st.done > 0 && <p className="text-xs text-white/50">Nenhum rosto que se repete ainda. Conforme a leitura avança, as pessoas aparecem aqui.</p>}
      {error && <p className="text-xs text-rose-300">{error}</p>}

      {open &&
        createPortal(
          <NameSheet
            person={open}
            isAdmin={isAdmin}
            known={st.people.map((p) => p.name!).filter(Boolean)}
            onClose={() => setOpen(null)}
            onChanged={(d) => {
              setOpen(d);
              void load();
            }}
          />,
          document.body,
        )}
    </div>
  );
}

/** Janela para dar nome (ou trocar), conferir as fotos e tirar as que não são da pessoa */
function NameSheet({ person, isAdmin, known, onClose, onChanged }: { person: Detail; isAdmin: boolean; known: string[]; onClose: () => void; onChanged: (d: Detail | null) => void }) {
  const [name, setName] = useState(person.name ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const merge = name.trim() && known.some((k) => k.toLowerCase() === name.trim().toLowerCase() && k !== person.name);

  const update = async (body: { name?: string | null; hidden?: boolean }, close = true) => {
    setBusy(true);
    setError(null);
    try {
      const d = await api<Detail>(`/api/faces/people/${person.id}`, { method: 'PUT', body });
      onChanged(d);
      if (close) onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const reject = async (faceId: string) => {
    try {
      await api(`/api/faces/faces/${faceId}/reject`, { method: 'POST' });
      onChanged(await api<Detail>(`/api/faces/people/${person.id}`));
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/65 sm:items-center" onClick={onClose}>
      <div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-3xl border border-sky-300/25 bg-[#0b1220] p-5 pb-[max(env(safe-area-inset-bottom),20px)] text-sm sm:rounded-3xl" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Dar nome">
        <div className="mb-4 flex items-center gap-3">
          <span className="block h-16 w-16 shrink-0 overflow-hidden rounded-full border-2 border-dashed border-amber-300/70 bg-white/5">{person.sample[0] && <img src={crop(person.sample[0].faceId)} alt="" className="h-full w-full object-cover" />}</span>
          <div className="min-w-0 flex-1">
            <b className="text-base text-white">{person.name ?? 'Quem é?'}</b>
            <p className="text-xs text-white/50">Aparece em {n(person.photos)} fotos</p>
          </div>
          <button onClick={onClose} className="rounded-full border border-white/15 p-2 text-white/70" aria-label="Fechar">
            <X className="h-4 w-4" />
          </button>
        </div>
        {isAdmin && (
          <>
            <input
              ref={input}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Nome (ex.: Esposa, Luiza)"
              maxLength={40}
              className="w-full rounded-xl border border-sky-300/35 bg-black/20 px-3 py-3 text-base text-white outline-none focus:border-sky-300/70"
            />
            <div className="mt-2 flex flex-wrap gap-2">
              {[...new Set([...known, ...SHORTCUTS])].slice(0, 10).map((s) => (
                <button key={s} onClick={() => setName(s)} className="rounded-xl border border-sky-300/25 px-3 py-1.5 text-[13px] text-sky-100">
                  {s}
                </button>
              ))}
            </div>
            {merge && <p className="mt-2 text-xs text-amber-200/80">Já existe “{name.trim()}”: as fotos dos dois grupos viram uma pessoa só.</p>}
          </>
        )}
        <p className="mt-4 mb-2 text-[11px] font-semibold tracking-[0.15em] text-white/45 uppercase">É a mesma pessoa?{isAdmin ? ' Toque no ✕ se não for' : ''}</p>
        <div className="grid grid-cols-3 gap-1.5">
          {person.sample.map((s) => (
            <div key={s.faceId} className="relative aspect-square overflow-hidden rounded-lg bg-white/5">
              <img src={crop(s.faceId)} alt="" loading="lazy" className="h-full w-full object-cover" />
              {isAdmin && (
                <button onClick={() => void reject(s.faceId)} className="absolute top-1 right-1 grid h-6 w-6 place-items-center rounded-full bg-black/60 text-xs text-rose-300" aria-label="Não é esta pessoa">
                  ✕
                </button>
              )}
            </div>
          ))}
        </div>
        {error && <p className="mt-3 text-xs text-rose-300">{error}</p>}
        {isAdmin && (
          <div className="mt-4 flex gap-2">
            {person.name ? (
              <button disabled={busy} onClick={() => void update({ name: null }, true)} className="flex-1 rounded-xl border border-white/15 py-3 text-white/70">
                Tirar o nome
              </button>
            ) : (
              <button disabled={busy} onClick={() => void update({ hidden: true }, true)} className="flex-1 rounded-xl border border-white/15 py-3 text-white/70">
                Ignorar
              </button>
            )}
            <button disabled={busy || !name.trim() || name.trim() === person.name} onClick={() => void update({ name: name.trim() })} className="flex-1 rounded-xl bg-sky-500 py-3 font-semibold text-[#04121f] disabled:opacity-40">
              Salvar nome
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
