import { useEffect, useState } from 'react';
import type { ServiceControlDto, ServiceControlListDto } from '@luna/shared/types';
import { api, errorMessage } from '../services/api';
import { Banner, Toggle } from './ui';

const LABEL: Record<ServiceControlDto['state'], string> = { ligado: 'Ligado', desligado: 'Desligado', parcial: 'Ligado em parte', ligando: 'Ligando…', desligando: 'Desligando…' };
const busy = (s: ServiceControlDto) => s.state === 'ligando' || s.state === 'desligando';

function detail(s: ServiceControlDto) {
  if (busy(s)) return LABEL[s.state];
  const n = s.state === 'parcial' ? ` (${s.running} de ${s.total})` : '';
  const when = s.last && s.last.on === (s.state !== 'desligado') ? ` · por ${s.last.by}, ${new Date(s.last.at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}` : '';
  return `${LABEL[s.state]}${n}${when}`;
}

/** Pede confirmação antes de desligar; nos serviços “fortes” é preciso digitar o nome. null = desistiu */
function confirmOff(s: ServiceControlDto): { confirm?: string } | null {
  const text = `Desligar ${s.name}?${s.warning ? `\n\n${s.warning}` : ''}\n\nEle fica desligado até você ligar de novo, mesmo se o servidor reiniciar.`;
  if (s.level !== 'forte') return window.confirm(text) ? {} : null;
  const typed = window.prompt(`${text}\n\nPara confirmar, digite: ${s.name}`);
  if (typed === null) return null;
  return { confirm: typed.trim().toLowerCase() === s.name.toLowerCase() ? s.name : typed };
}

/** Sistemas › Ligar e desligar: chave de cada serviço do servidor (só administrador). */
export function ServiceControl() {
  const [data, setData] = useState<ServiceControlListDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  const changing = data?.items.some(busy) ?? false;
  useEffect(() => {
    const load = () => document.visibilityState === 'visible' && api<ServiceControlListDto>('/api/service-control').then(setData, () => undefined);
    void load();
    const t = setInterval(load, changing ? 2_000 : 30_000);
    return () => clearInterval(t);
  }, [changing]);
  const change = async (s: ServiceControlDto, on: boolean) => {
    const extra = on ? {} : confirmOff(s);
    if (!extra) return;
    setError(null);
    setSending(s.id);
    try {
      setData(await api<ServiceControlListDto>(`/api/service-control/${s.id}`, { method: 'POST', body: { on, ...extra } }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSending(null);
    }
  };
  if (!data) return null;
  return (
    <div className="sy-card" style={{ marginBottom: 16 }}>
      <p className="sy-label">Ligar e desligar</p>
      {error && <Banner onClose={() => setError(null)}>{error}</Banner>}
      {!data.available && <p className="sy-empty">O controle dos serviços não está respondendo no servidor.</p>}
      <div className="sc-grid">
        {data.items.map((s) => (
          <div key={s.id} className="sc-row">
            <span className="sy-logo">{s.emoji}</span>
            <div className="min-w-0 flex-1">
              <b>{s.name}</b>
              <small className={s.state === 'desligado' ? 'down' : ''}>{detail(s)}</small>
              {s.error && <small className="down">Erro: {s.error}</small>}
              {s.level === 'fixo' && s.warning && <small>{s.warning}</small>}
            </div>
            {s.state === 'parcial' && s.level !== 'fixo' && (
              <button className="text-xs text-sky-300" disabled={sending === s.id} onClick={() => void change(s, true)}>
                Ligar tudo
              </button>
            )}
            {s.level !== 'fixo' && <Toggle label={`${s.name}: ligar ou desligar`} checked={s.state !== 'desligado' && s.state !== 'desligando'} disabled={busy(s) || sending === s.id} onChange={(v) => void change(s, v)} />}
          </div>
        ))}
      </div>
    </div>
  );
}
