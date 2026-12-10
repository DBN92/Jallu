import { useEffect, useState } from 'react';
import { api, errorMessage } from '../../services/api';
import { currentEndpoint, enablePush, pushSupport } from '../../lib/push';
import { useLuiza, type Alerts, type LuizaStatus } from '../../stores/luiza';
import { Check, Sheet, useSave } from './LuizaSheets';

type Opt = [string, string];
const OFF = '';
const VESPERA: Opt[] = [[OFF, 'Não avisar'], ['18:00', 'às 18h'], ['19:00', 'às 19h'], ['20:00', 'às 20h'], ['21:00', 'às 21h'], ['22:00', 'às 22h']];
const ANTES: Opt[] = [[OFF, 'Não avisar'], ['0.5', '30 min antes'], ['1', '1 hora antes'], ['2', '2 horas antes'], ['3', '3 horas antes']];
const MED_ANTES: Opt[] = [['0', 'Na hora'], ['5', '5 min antes'], ['10', '10 min antes'], ['15', '15 min antes'], ['30', '30 min antes']];
const MED_DE_NOVO: Opt[] = [['0', 'Não'], ['10', '10 min depois'], ['15', '15 min depois'], ['30', '30 min depois'], ['60', '1 hora depois']];
const MAMADA: Opt[] = [['1.5', '1h30'], ['2', '2 horas'], ['2.5', '2h30'], ['3', '3 horas'], ['3.5', '3h30'], ['4', '4 horas']];
const SILENCIO: Opt[] = [[OFF, 'Avisar também'], ['22:00-06:00', 'Quieto 22h–6h'], ['23:00-06:00', 'Quieto 23h–6h'], ['00:00-06:00', 'Quieto 0h–6h']];
const DIARIO: Opt[] = [['08:00', 'às 8h'], ['09:00', 'às 9h'], ['10:00', 'às 10h'], ['12:00', 'ao meio-dia'], ['19:00', 'às 19h']];

function Select({ label, value, opts, onChange }: { label: string; value: string; opts: Opt[]; onChange: (v: string) => void }) {
  // Valor salvo que não está na lista (ex.: mudado por outro aparelho) continua aparecendo
  const list = opts.some(([v]) => v === value) ? opts : [...opts, [value, value] as Opt];
  return (
    <div>
      <label className="cr-fl">{label}</label>
      <select className="cr-inp" value={value} onChange={(e) => onChange(e.target.value)}>
        {list.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Este celular recebe os avisos? Ativar e mandar um teste */
function ThisPhone() {
  const [state, setState] = useState<'loading' | 'on' | 'off' | 'unsupported'>('loading');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const sup = pushSupport();
    if (!sup.ok) {
      setState('unsupported');
      setMsg(sup.why ?? null);
      return;
    }
    void currentEndpoint().then((e) => setState(e && Notification.permission === 'granted' ? 'on' : 'off'));
  }, []);
  const act = async (fn: () => Promise<void>, ok: string) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      setMsg(ok);
    } catch (e) {
      setMsg(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="cr-card lz-phone">
      <div>
        <b>{state === 'on' ? 'Este aparelho recebe os avisos' : state === 'unsupported' ? 'Este aparelho não recebe avisos' : 'Avisos desligados neste aparelho'}</b>
        <small>{msg ?? (state === 'on' ? 'Os avisos vão para os celulares da mamãe e do papai que ativaram.' : state === 'off' ? 'Cada celular precisa ativar uma vez.' : '')}</small>
      </div>
      {state === 'off' && (
        <button className="cr-chip on" disabled={busy} onClick={() => void act(async () => (await enablePush(), setState('on')), 'Pronto! Avisos ligados neste aparelho.')}>
          Ativar
        </button>
      )}
      {state === 'on' && (
        <button className="cr-chip" disabled={busy} onClick={() => void act(async () => void (await api('/api/push/test', { body: { endpoint: (await currentEndpoint()) ?? undefined } })), 'Aviso de teste enviado. Deve chegar em instantes.')}>
          Testar
        </button>
      )}
    </div>
  );
}

/** Avisos da Luiza: consultas, remédios, mamadas e o resumo do dia — cada um com o seu tempo */
export function AlertsSheet({ onClose }: { onClose: () => void }) {
  const st = useLuiza((s) => s.status);
  const { busy, err, run } = useSave();
  if (!st) return null;
  const a = st.alerts;
  const save = (patch: { [K in keyof Alerts]?: Partial<Alerts[K]> }) => void run(() => api<LuizaStatus>('/api/luiza/alerts', { method: 'PUT', body: patch }));
  const quiet = a.mamada.quietFrom && a.mamada.quietTo ? `${a.mamada.quietFrom}-${a.mamada.quietTo}` : OFF;
  return (
    <Sheet title="Avisos" onClose={onClose}>
      <ThisPhone />

      <Check on={a.consulta.on} onClick={() => save({ consulta: { on: !a.consulta.on } })} title="Consultas e exames" sub="Com as perguntas anotadas para levar." />
      {a.consulta.on && (
        <div className="cr-g2">
          <Select label="Na véspera" value={a.consulta.dayBefore ?? OFF} opts={VESPERA} onChange={(v) => save({ consulta: { dayBefore: v || null } })} />
          <Select label="No dia" value={a.consulta.hoursBefore == null ? OFF : String(a.consulta.hoursBefore)} opts={ANTES} onChange={(v) => save({ consulta: { hoursBefore: v ? Number(v) : null } })} />
        </div>
      )}

      <div className="lz-alert-gap" />
      <Check on={a.remedio.on} onClick={() => save({ remedio: { on: !a.remedio.on } })} title="Remédios" sub="Pelo intervalo de cada remédio, contando do último “dei”." />
      {a.remedio.on && (
        <div className="cr-g2">
          <Select label="Avisar" value={String(a.remedio.minutesBefore)} opts={MED_ANTES} onChange={(v) => save({ remedio: { minutesBefore: Number(v) } })} />
          <Select label="Ninguém deu? De novo" value={String(a.remedio.repeatMin)} opts={MED_DE_NOVO} onChange={(v) => save({ remedio: { repeatMin: Number(v) } })} />
        </div>
      )}

      <div className="lz-alert-gap" />
      <Check
        on={a.mamada.on}
        onClick={() => save({ mamada: { on: !a.mamada.on } })}
        title="Alimentação"
        sub={st.phase === 'bebe' ? 'Quando passar o tempo desde a última mamada anotada.' : 'Começa depois do nascimento, contando da última mamada anotada.'}
      />
      {a.mamada.on && (
        <div className="cr-g2">
          <Select label="Avisar depois de" value={String(a.mamada.everyHours)} opts={MAMADA} onChange={(v) => save({ mamada: { everyHours: Number(v) } })} />
          <Select
            label="De madrugada"
            value={quiet}
            opts={SILENCIO}
            onChange={(v) => {
              const [f, t] = v ? v.split('-') : [null, null];
              save({ mamada: { quietFrom: f ?? null, quietTo: t ?? null } });
            }}
          />
        </div>
      )}

      <div className="lz-alert-gap" />
      <Check on={a.daily.on} onClick={() => save({ daily: { on: !a.daily.on } })} title="Vacinas, mala e primeiros dias" sub="Um aviso por dia, só quando tiver algo chegando." />
      {a.daily.on && (
        <div className="cr-g2">
          <Select label="Horário" value={a.daily.at} opts={DIARIO} onChange={(v) => save({ daily: { at: v } })} />
          <div />
        </div>
      )}

      {err && <p className="cr-err">{err}</p>}
      {busy && <p className="cr-note">Salvando…</p>}
      <p className="cr-note">Os ajustes valem para a família toda; os avisos chegam em cada celular que tocou em Ativar.</p>
    </Sheet>
  );
}
