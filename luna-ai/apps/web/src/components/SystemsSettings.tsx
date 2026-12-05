import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { SystemStatusDto } from '@luna/shared/types';
import { api, errorMessage } from '../services/api';

type Form = { id?: string; name: string; emoji: string; url: string; unit: string };
const EMPTY: Form = { name: '', emoji: '🖥', url: '', unit: '' };

/**
 * Ajustes › Sistemas: os sistemas que a Luna acompanha. Endereço = verificado a cada minuto (no ar,
 * tempo de resposta); serviço = nome do serviço systemd no servidor (processador e memória).
 */
export function SystemsSettings({ isAdmin }: { isAdmin: boolean }) {
  const [list, setList] = useState<SystemStatusDto[] | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => api<SystemStatusDto[]>('/api/systems').then(setList, (e) => setError(errorMessage(e)));
  useEffect(() => {
    void load();
  }, []);
  const save = async () => {
    if (!form) return;
    setError(null);
    try {
      await api('/api/systems', { method: 'PUT', body: form });
      setForm(null);
      await load();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const remove = async (id: string) => {
    if (!window.confirm('Parar de acompanhar este sistema?')) return;
    await api(`/api/systems/${id}`, { method: 'DELETE' }).catch((e) => setError(errorMessage(e)));
    await load();
  };
  // 16 px: com letra menor o iPhone dá zoom na página ao tocar no campo (e ela fica deslocada)
  const input = 'w-full rounded-xl border border-white/10 bg-black/20 px-3 py-2 text-base text-white outline-none focus:border-sky-300/50';
  return (
    <div id="sistemas" className="space-y-3 p-4 text-sm">
      <p className="text-xs text-white/50">
        A Luna acessa o endereço de cada sistema a cada minuto (está no ar? quanto demora?) e, se ele roda neste servidor como serviço, lê o processador e a memória. Avisa no celular quando um sistema cai e quando volta. <Link to="/sistemas" className="text-sky-300 underline">Ver sistemas</Link>
      </p>
      {list?.map((s) => (
        <div key={s.id} className="flex items-center gap-3 rounded-xl border border-white/10 px-3 py-2">
          <span className="text-xl">{s.emoji}</span>
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-white">{s.name}</p>
            <p className="truncate text-xs text-white/50">
              {s.url ?? 'sem endereço'}
              {s.unit ? ` · serviço ${s.unit}` : ''}
            </p>
          </div>
          {isAdmin && (
            <>
              <button className="text-xs text-sky-300" onClick={() => setForm({ id: s.id, name: s.name, emoji: s.emoji, url: s.url ?? '', unit: s.unit ?? '' })}>
                Editar
              </button>
              <button className="text-xs text-rose-300" onClick={() => void remove(s.id)}>
                Remover
              </button>
            </>
          )}
        </div>
      ))}
      {isAdmin && !form && (
        <button className="rounded-full border border-sky-300/40 px-4 py-2 text-xs text-sky-100" onClick={() => setForm({ ...EMPTY })}>
          + Adicionar sistema
        </button>
      )}
      {form && (
        <div className="space-y-2 rounded-xl border border-sky-300/25 p-3">
          <div className="flex gap-2">
            <input className={`${input} w-16 text-center`} value={form.emoji} onChange={(e) => setForm({ ...form, emoji: e.target.value })} aria-label="Ícone" maxLength={4} />
            <input className={input} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Nome (ex.: BeeMash)" maxLength={40} />
          </div>
          <input className={input} value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="Endereço (ex.: https://beemash.dbncustom.com)" inputMode="url" autoCapitalize="none" />
          <input className={input} value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} placeholder="Serviço no servidor (opcional, ex.: beemash)" autoCapitalize="none" />
          <p className="text-[11px] text-white/45">O nome do serviço é o que você usa em “systemctl status …”. Sem ele, a Luna mostra só se está no ar e o tempo de resposta.</p>
          <div className="flex gap-2">
            <button className="rounded-full bg-sky-300 px-4 py-2 text-xs font-semibold text-black" onClick={() => void save()}>
              Salvar
            </button>
            <button className="rounded-full border border-white/15 px-4 py-2 text-xs text-white/70" onClick={() => setForm(null)}>
              Cancelar
            </button>
          </div>
        </div>
      )}
      {error && <p className="text-xs text-rose-300">{error}</p>}
    </div>
  );
}
