import { useEffect, useState, type ReactNode } from 'react';
import { Clock } from 'lucide-react';
import { useCameras } from '../../stores/cameras';
import { api, errorMessage } from '../../services/api';
import { DateField, Sheet as BaseSheet, todayIso } from '../car/CarSheets';
import { GROUP_NAME, brDay, useLuiza, type AgendaItem, type BagGroup, type Growth, type LogKind, type LuizaStatus, type Med, type Role, type Vaccine } from '../../stores/luiza';
import { LiveBgSettings } from '../../backgrounds/LiveBgSettings';

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const name = useLuiza((s) => s.status?.profile.name ?? 'Luiza');
  return (
    <BaseSheet title={title} onClose={onClose} module={name}>
      {children}
    </BaseSheet>
  );
}

/** Salva e devolve a situação nova (o servidor responde sempre com o status completo) */
export function useSave() {
  const set = useLuiza((s) => s.set);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = async (fn: () => Promise<LuizaStatus>, done?: () => void) => {
    setBusy(true);
    setErr(null);
    try {
      set(await fn());
      done?.();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, err, run };
}
const put = (url: string, body: unknown) => api<LuizaStatus>(url, { method: 'PUT', body });
const post = (url: string, body: unknown) => api<LuizaStatus>(url, { body });
const del = (url: string) => api<LuizaStatus>(url, { method: 'DELETE' });

/** “3,250” / “3.25” → 3.25 */
export const decNum = (s: string) => {
  const t = s.replace(',', '.').replace(/[^\d.]/g, '');
  const n = Number(t);
  return t && Number.isFinite(n) && n > 0 ? n : null;
};
const nowHm = () => {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
/** Data + hora do aparelho → ISO (o iPhone está no fuso da casa) */
const isoOf = (date: string, time: string) => new Date(`${date}T${time}:00`).toISOString();

export function TimeField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <label className="cr-inp cr-date">
      <span className={value ? '' : 'cr-ph'}>{value || 'sem hora'}</span>
      <Clock size={17} />
      <input type="time" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Hora" />
    </label>
  );
}
export function Chips<T extends string>({ opts, value, onChange }: { opts: [T, string][]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="cr-chips">
      {opts.map(([k, label]) => (
        <button key={k} className={`cr-chip${value === k ? ' on' : ''}`} onClick={() => onChange(k)}>
          {label}
        </button>
      ))}
    </div>
  );
}
export function Check({ on, onClick, title, sub }: { on: boolean; onClick: () => void; title: string; sub?: string }) {
  return (
    <button className={`cr-full${on ? ' on' : ''}`} onClick={onClick} aria-pressed={on}>
      <span className="cr-box">{on ? '✓' : ''}</span>
      <span>
        <b>{title}</b>
        {sub && <small>{sub}</small>}
      </span>
    </button>
  );
}

/* ---------------- Consulta, exame ou compromisso ---------------- */
/** Próxima consulta do pré-natal: a cada 4 semanas até 28, a cada 2 até 36, depois toda semana */
export function nextVisit(from: AgendaItem, weeks: number | null): Partial<AgendaItem> {
  const every = weeks == null ? 28 : weeks < 28 ? 28 : weeks < 36 ? 14 : 7;
  const d = new Date(`${from.date}T12:00:00`);
  d.setDate(d.getDate() + every);
  const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return { kind: from.kind, title: from.title, date: iso, time: from.time, place: from.place };
}
export function AgendaSheet({ item, from, onNext, onClose }: { item?: AgendaItem; from?: Partial<AgendaItem>; onNext?: (p: Partial<AgendaItem>) => void; onClose: () => void }) {
  const st = useLuiza((s) => s.status);
  const pre = item ?? from;
  const [kind, setKind] = useState<AgendaItem['kind']>(pre?.kind ?? 'consulta');
  const [title, setTitle] = useState(pre?.title ?? (st?.phase === 'gestacao' ? 'Consulta pré-natal' : ''));
  const [date, setDate] = useState(pre?.date ?? '');
  const [time, setTime] = useState(pre?.time ?? '');
  const [place, setPlace] = useState(pre?.place ?? '');
  const [note, setNote] = useState(item?.note ?? '');
  const { busy, err, run } = useSave();
  const body = { kind, title: title.trim() || (kind === 'consulta' ? 'Consulta' : kind === 'exame' ? 'Exame' : ''), date, time: time || null, place, note };
  return (
    <Sheet title={item ? 'Compromisso' : from ? 'Próxima consulta' : 'Marcar consulta ou exame'} onClose={onClose}>
      <Chips opts={[['consulta', 'Consulta'], ['exame', 'Exame'], ['outro', 'Outro']]} value={kind} onChange={setKind} />
      <label className="cr-fl">O quê</label>
      <input className="cr-inp" value={title} maxLength={60} placeholder={kind === 'consulta' ? 'ex.: Consulta pré-natal' : kind === 'exame' ? 'ex.: Ultrassom do 3º trimestre' : 'ex.: Curso de gestantes'} onChange={(e) => setTitle(e.target.value)} />
      <div className="cr-g2">
        <div>
          <label className="cr-fl">Data</label>
          <DateField value={date} onChange={setDate} />
        </div>
        <div>
          <label className="cr-fl">Hora</label>
          <TimeField value={time} onChange={setTime} />
        </div>
      </div>
      <label className="cr-fl">Onde</label>
      <input className="cr-inp" value={place} maxLength={60} placeholder="ex.: Hospital, clínica" onChange={(e) => setPlace(e.target.value)} />
      <label className="cr-fl">{item && (item.done || item.daysLeft < 0) ? 'O que foi dito na consulta' : 'Anotação'}</label>
      <textarea className="cr-inp" rows={2} value={note} maxLength={300} placeholder={item && (item.done || item.daysLeft < 0) ? 'ex.: pressão 11 por 7, tudo bem; voltar em 2 semanas' : ''} style={{ resize: 'none' }} onChange={(e) => setNote(e.target.value)} />
      {err && <p className="cr-err">{err}</p>}
      <button className="cr-go" disabled={busy || !date || !body.title} onClick={() => run(() => (item ? put(`/api/luiza/agenda/${item.id}`, body) : post('/api/luiza/agenda', body)), onClose)}>
        Salvar
      </button>
      {item && (
        <>
          <button className="cr-ghost" disabled={busy} onClick={() => run(() => put(`/api/luiza/agenda/${item.id}/done`, { done: !item.done }), onClose)}>
            {item.done ? 'Desmarcar como feito' : 'Marcar como feito'}
          </button>
          {onNext && item.kind === 'consulta' && (
            <button className="cr-ghost" disabled={busy} onClick={() => onNext(nextVisit(item, st?.gestation?.weeks ?? null))}>
              Marcar a próxima consulta
            </button>
          )}
          <button className="cr-ghost danger" disabled={busy} onClick={() => run(() => del(`/api/luiza/agenda/${item.id}`), onClose)}>
            Apagar
          </button>
        </>
      )}
    </Sheet>
  );
}

/* ---------------- Pergunta para a consulta ---------------- */
export function QuestionSheet({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState('');
  const { busy, err, run } = useSave();
  return (
    <Sheet title="Pergunta para a consulta" onClose={onClose}>
      <textarea className="cr-inp" rows={3} autoFocus value={text} maxLength={160} placeholder="ex.: Até quando pode viajar de carro?" style={{ resize: 'none' }} onChange={(e) => setText(e.target.value)} />
      {err && <p className="cr-err">{err}</p>}
      <button className="cr-go" disabled={busy || !text.trim()} onClick={() => run(() => post('/api/luiza/questions', { text }), onClose)}>
        Anotar
      </button>
      <p className="cr-note">Também dá para pedir para a Luna: “Luna, pergunta pra obstetra se pode tomar café”.</p>
    </Sheet>
  );
}

/* ---------------- Item novo na mala ---------------- */
export function BagSheet({ onClose }: { onClose: () => void }) {
  const [group, setGroup] = useState<BagGroup>('luiza');
  const [text, setText] = useState('');
  const { busy, err, run } = useSave();
  return (
    <Sheet title="Item na mala" onClose={onClose}>
      <Chips opts={(Object.keys(GROUP_NAME) as BagGroup[]).map((g) => [g, GROUP_NAME[g]])} value={group} onChange={setGroup} />
      <label className="cr-fl">O quê</label>
      <input className="cr-inp" autoFocus value={text} maxLength={60} placeholder="ex.: Travesseiro de amamentação" onChange={(e) => setText(e.target.value)} />
      {err && <p className="cr-err">{err}</p>}
      <button className="cr-go" disabled={busy || !text.trim()} onClick={() => run(() => api<LuizaStatus>('/api/luiza/bag', { body: { group, text } }), onClose)}>
        Pôr na lista
      </button>
    </Sheet>
  );
}

/* ---------------- Vacina: marcar tomada, desmarcar, apagar ---------------- */
export function VaccineSheet({ v, onClose }: { v: Vaccine; onClose: () => void }) {
  const [date, setDate] = useState(v.doneDate ?? todayIso());
  const { busy, err, run } = useSave();
  return (
    <Sheet title="Vacina" onClose={onClose}>
      <p style={{ fontSize: 16, fontWeight: 600 }}>{v.name}</p>
      <p className="cr-note" style={{ marginTop: 4 }}>
        {v.who === 'mae' ? 'Da mãe' : 'Da bebê'} · {v.when}
        {v.note ? ` · ${v.note}` : ''}
        {v.by ? ` · marcada por ${v.by}` : ''}
      </p>
      <label className="cr-fl">Tomada em</label>
      <DateField value={date} onChange={setDate} max={todayIso()} />
      {err && <p className="cr-err">{err}</p>}
      <button className="cr-go" disabled={busy || !date} onClick={() => run(() => put(`/api/luiza/vaccines/${v.id}`, { doneDate: date }), onClose)}>
        {v.doneDate ? 'Salvar data' : 'Marcar como tomada'}
      </button>
      {v.doneDate && (
        <button className="cr-ghost" disabled={busy} onClick={() => run(() => put(`/api/luiza/vaccines/${v.id}`, { doneDate: null }), onClose)}>
          Desmarcar
        </button>
      )}
      <button className="cr-ghost danger" disabled={busy} onClick={() => run(() => del(`/api/luiza/vaccines/${v.id}`), onClose)}>
        Tirar do calendário
      </button>
      <p className="cr-note">O calendário segue o do SUS. Confira sempre com a caderneta e com o pediatra ou a obstetra.</p>
    </Sheet>
  );
}

export function NewVaccineSheet({ onClose }: { onClose: () => void }) {
  const [who, setWho] = useState<'bebe' | 'mae'>('bebe');
  const [name, setName] = useState('');
  const [months, setMonths] = useState('');
  const [week, setWeek] = useState('');
  const [note, setNote] = useState('');
  const { busy, err, run } = useSave();
  const m = Number(months.replace(',', '.'));
  const w = Number(week);
  return (
    <Sheet title="Nova vacina" onClose={onClose}>
      <Chips opts={[['bebe', 'Da bebê'], ['mae', 'Da mãe']]} value={who} onChange={setWho} />
      <label className="cr-fl">Vacina</label>
      <input className="cr-inp" value={name} maxLength={60} placeholder="ex.: Meningocócica B (particular)" onChange={(e) => setName(e.target.value)} />
      <label className="cr-fl">{who === 'bebe' ? 'Com quantos meses' : 'A partir de qual semana'}</label>
      {who === 'bebe' ? (
        <input className="cr-inp" inputMode="decimal" value={months} placeholder="ex.: 3" onChange={(e) => setMonths(e.target.value)} />
      ) : (
        <input className="cr-inp" inputMode="numeric" value={week} placeholder="ex.: 28" onChange={(e) => setWeek(e.target.value)} />
      )}
      <label className="cr-fl">Anotação</label>
      <input className="cr-inp" value={note} maxLength={80} placeholder="ex.: 1ª dose, clínica particular" onChange={(e) => setNote(e.target.value)} />
      {err && <p className="cr-err">{err}</p>}
      <button
        className="cr-go"
        disabled={busy || !name.trim() || (who === 'bebe' ? !(m >= 0 && months.trim()) : !(w >= 0 && week.trim()))}
        onClick={() => run(() => post('/api/luiza/vaccines', { who, name, ageDays: who === 'bebe' ? Math.round(m * 30.44) : null, fromWeek: who === 'mae' ? Math.round(w) : null, note }), onClose)}
      >
        Pôr no calendário
      </button>
    </Sheet>
  );
}

/* ---------------- Medidas (peso, altura, cabeça) ---------------- */
export function GrowthSheet({ item, onClose }: { item?: Growth; onClose: () => void }) {
  const [date, setDate] = useState(item?.date ?? todayIso());
  const [w, setW] = useState(numText(item?.weight));
  const [l, setL] = useState(numText(item?.length));
  const [h, setH] = useState(numText(item?.head));
  const { busy, err, run } = useSave();
  const ok = decNum(w) || decNum(l) || decNum(h);
  return (
    <Sheet title={item ? (item.id === 'nascimento' ? 'Medidas do nascimento' : 'Editar medida') : 'Nova medida'} onClose={onClose}>
      {item?.id !== 'nascimento' && (
        <>
          <label className="cr-fl">Data</label>
          <DateField value={date} onChange={setDate} max={todayIso()} />
        </>
      )}
      <div className="lz-g3">
        <div>
          <label className="cr-fl">Peso (kg)</label>
          <input className="cr-inp" inputMode="decimal" value={w} placeholder="5,1" onChange={(e) => setW(e.target.value)} />
        </div>
        <div>
          <label className="cr-fl">Altura (cm)</label>
          <input className="cr-inp" inputMode="decimal" value={l} placeholder="57" onChange={(e) => setL(e.target.value)} />
        </div>
        <div>
          <label className="cr-fl">Cabeça (cm)</label>
          <input className="cr-inp" inputMode="decimal" value={h} placeholder="38" onChange={(e) => setH(e.target.value)} />
        </div>
      </div>
      {err && <p className="cr-err">{err}</p>}
      <button className="cr-go" disabled={busy || !ok} onClick={() => run(() => (item ? put(`/api/luiza/growth/${item.id}`, { date, weight: decNum(w), length: decNum(l), head: decNum(h) }) : post('/api/luiza/growth', { date, weight: decNum(w), length: decNum(l), head: decNum(h) })), onClose)}>
        Salvar
      </button>
      <p className="cr-note">Os números da consulta ficam na curva da OMS, a mesma da caderneta.</p>
    </Sheet>
  );
}

/** 1.85 → “1,85” para o campo */
const numText = (n: number | null | undefined) => (n == null ? '' : String(n).replace('.', ','));
/** Peso do ultrassom: aceita “1,85” (kg) ou “1850” (gramas) */
const kgOrGrams = (s: string) => {
  const n = decNum(s);
  return n == null ? null : n > 20 ? Math.round(n) / 1000 : n;
};
export function EstimateSheet({ onClose }: { onClose: () => void }) {
  const st = useLuiza((s) => s.status);
  const e = st?.profile.estimate;
  const [date, setDate] = useState(e?.date ?? todayIso());
  const [w, setW] = useState(numText(e?.weight));
  const [l, setL] = useState(numText(e?.length));
  const { busy, err, run } = useSave();
  const weight = kgOrGrams(w);
  const length = decNum(l);
  return (
    <Sheet title="Peso e tamanho" onClose={onClose}>
      <label className="cr-fl">Data do ultrassom</label>
      <DateField value={date} onChange={setDate} max={todayIso()} />
      <div className="lz-g3 lz-g2">
        <div>
          <label className="cr-fl">Peso (kg ou g)</label>
          <input className="cr-inp" inputMode="decimal" value={w} placeholder="1,85" onChange={(ev) => setW(ev.target.value)} />
        </div>
        <div>
          <label className="cr-fl">Tamanho (cm)</label>
          <input className="cr-inp" inputMode="decimal" value={l} placeholder="43" onChange={(ev) => setL(ev.target.value)} />
        </div>
      </div>
      {err && <p className="cr-err">{err}</p>}
      <button className="cr-go" disabled={busy || (weight == null && length == null)} onClick={() => run(() => put('/api/luiza/estimate', { estimate: { date, weight, length } }), onClose)}>
        Salvar
      </button>
      {e && (
        <button className="cr-ghost" disabled={busy} onClick={() => run(() => put('/api/luiza/estimate', { estimate: null }), onClose)}>
          Apagar e voltar para a média
        </button>
      )}
      <p className="cr-note">Os números do laudo do ultrassom (peso fetal estimado). Pode escrever em gramas, como “1850”.</p>
    </Sheet>
  );
}

/* ---------------- Rotina: mamada, fralda, sono, febre, remédio ---------------- */
const SIDES: [string, string][] = [
  ['peito esquerdo', 'Esquerdo'],
  ['peito direito', 'Direito'],
  ['os dois peitos', 'Os dois'],
  ['mamadeira', 'Mamadeira'],
];
const DIAPER: [string, string][] = [
  ['xixi', 'Xixi'],
  ['cocô', 'Cocô'],
  ['xixi e cocô', 'Os dois'],
];
export function LogSheet({ kind: k0, med, onClose }: { kind: LogKind; med?: Med; onClose: () => void }) {
  const st = useLuiza((s) => s.status);
  const [kind, setKind] = useState<LogKind>(k0);
  const [date, setDate] = useState(todayIso());
  const [time, setTime] = useState(nowHm());
  const [detail, setDetail] = useState(k0 === 'mamada' ? 'peito esquerdo' : k0 === 'fralda' ? 'xixi' : '');
  const [value, setValue] = useState('');
  const [medId, setMedId] = useState<string | null>(med?.id ?? null);
  const { busy, err, run } = useSave();
  useEffect(() => {
    if (kind === 'mamada' && !SIDES.some(([v]) => v === detail)) setDetail('peito esquerdo');
    if (kind === 'fralda' && !DIAPER.some(([v]) => v === detail)) setDetail('xixi');
  }, [kind, detail]);
  const temp = decNum(value);
  const ok = kind === 'febre' ? temp != null && temp >= 34 && temp <= 43 : kind === 'remedio' ? !!medId || !!detail.trim() : true;
  const title = { mamada: 'Mamada', fralda: 'Fralda', sono: 'Sono', febre: 'Febre', remedio: 'Remédio' }[kind];
  return (
    <Sheet title={title} onClose={onClose}>
      {!med && (
        <Chips
          opts={[
            ['mamada', 'Mamada'],
            ['fralda', 'Fralda'],
            ['sono', 'Sono'],
            ['febre', 'Febre'],
            ['remedio', 'Remédio'],
          ]}
          value={kind}
          onChange={setKind}
        />
      )}
      {kind === 'mamada' && (
        <>
          <label className="cr-fl">Como</label>
          <Chips opts={SIDES} value={detail} onChange={setDetail} />
          <label className="cr-fl">Quantos minutos (opcional)</label>
          <input className="cr-inp" inputMode="numeric" value={value} placeholder="ex.: 15" onChange={(e) => setValue(e.target.value)} />
        </>
      )}
      {kind === 'fralda' && (
        <>
          <label className="cr-fl">O quê</label>
          <Chips opts={DIAPER} value={detail} onChange={setDetail} />
        </>
      )}
      {kind === 'sono' && (
        <>
          <label className="cr-fl">Quanto tempo dormiu (minutos)</label>
          <input className="cr-inp" inputMode="numeric" value={value} placeholder="ex.: 90" onChange={(e) => setValue(e.target.value)} />
        </>
      )}
      {kind === 'febre' && (
        <>
          <label className="cr-fl">Temperatura (°C)</label>
          <input className="cr-inp" inputMode="decimal" autoFocus value={value} placeholder="ex.: 37,8" onChange={(e) => setValue(e.target.value)} />
          <label className="cr-fl">Anotação</label>
          <input className="cr-inp" value={detail} maxLength={80} placeholder="ex.: depois do banho, axila" onChange={(e) => setDetail(e.target.value)} />
        </>
      )}
      {kind === 'remedio' && (
        <>
          <label className="cr-fl">Qual</label>
          {(st?.meds.filter((m) => m.active).length ?? 0) > 0 && (
            <div className="cr-chips" style={{ marginBottom: 8 }}>
              {st!.meds
                .filter((m) => m.active)
                .map((m) => (
                  <button key={m.id} className={`cr-chip${medId === m.id ? ' on' : ''}`} onClick={() => (setMedId(m.id), setDetail(''))}>
                    {m.name}
                  </button>
                ))}
            </div>
          )}
          {!med && <input className="cr-inp" value={detail} maxLength={80} placeholder="ou escreva: nome e dose" onChange={(e) => (setDetail(e.target.value), setMedId(null))} />}
        </>
      )}
      <div className="cr-g2">
        <div>
          <label className="cr-fl">Dia</label>
          <DateField value={date} onChange={setDate} max={todayIso()} />
        </div>
        <div>
          <label className="cr-fl">Hora</label>
          <TimeField value={time} onChange={setTime} />
        </div>
      </div>
      {err && <p className="cr-err">{err}</p>}
      <button
        className="cr-go"
        disabled={busy || !ok || !time}
        onClick={() =>
          run(
            () =>
              post('/api/luiza/logs', {
                kind,
                at: isoOf(date, time),
                value: kind === 'febre' ? temp : kind === 'mamada' || kind === 'sono' ? (Number(value) > 0 ? Math.round(Number(value)) : null) : null,
                detail: detail.trim() || null,
                medId: kind === 'remedio' ? medId : null,
              }),
            onClose,
          )
        }
      >
        {kind === 'remedio' ? 'Dei' : 'Anotar'}
      </button>
      {kind === 'febre' && <p className="cr-note">Isto é só um registro para mostrar ao pediatra. Em caso de dúvida, ligue para o pediatra.</p>}
    </Sheet>
  );
}

/* ---------------- Remédio com horário ---------------- */
export function MedSheet({ med, onClose }: { med?: Med; onClose: () => void }) {
  const [name, setName] = useState(med?.name ?? '');
  const [dose, setDose] = useState(med?.dose ?? '');
  const [every, setEvery] = useState(String(med?.everyHours ?? 6));
  const [until, setUntil] = useState(med?.until ?? '');
  const { busy, err, run } = useSave();
  const h = Number(every.replace(',', '.'));
  return (
    <Sheet title={med ? 'Remédio' : 'Novo remédio'} onClose={onClose}>
      <label className="cr-fl">Remédio</label>
      <input className="cr-inp" value={name} maxLength={40} placeholder="ex.: Paracetamol" onChange={(e) => setName(e.target.value)} />
      <div className="cr-g2">
        <div>
          <label className="cr-fl">Dose</label>
          <input className="cr-inp" value={dose} maxLength={40} placeholder="ex.: 5 gotas" onChange={(e) => setDose(e.target.value)} />
        </div>
        <div>
          <label className="cr-fl">A cada (horas)</label>
          <input className="cr-inp" inputMode="decimal" value={every} onChange={(e) => setEvery(e.target.value)} />
        </div>
      </div>
      <label className="cr-fl">Até (opcional)</label>
      <DateField value={until} onChange={setUntil} />
      {err && <p className="cr-err">{err}</p>}
      <button className="cr-go" disabled={busy || !name.trim() || !(h >= 1 && h <= 72)} onClick={() => run(() => put('/api/luiza/meds', { id: med?.id, name, dose, everyHours: h, until: until || null, active: med?.active ?? true }), onClose)}>
        Salvar
      </button>
      {med && (
        <>
          <button className="cr-ghost" disabled={busy} onClick={() => run(() => put('/api/luiza/meds', { ...med, active: !med.active }), onClose)}>
            {med.active ? 'Parar os lembretes' : 'Voltar a lembrar'}
          </button>
          <button className="cr-ghost danger" disabled={busy} onClick={() => run(() => del(`/api/luiza/meds/${med.id}`), onClose)}>
            Apagar
          </button>
        </>
      )}
      <p className="cr-note">Use a dose e o intervalo que o pediatra passou. Na hora da próxima dose chega um aviso nos dois iPhones, até alguém tocar em “dei”.</p>
    </Sheet>
  );
}

/* ---------------- Marco ---------------- */
const IDEAS = ['Primeiro sorriso', 'Segurou a cabeça', 'Rolou', 'Sentou sozinha', 'Engatinhou', 'Primeiro dentinho', 'Primeira palavra', 'Primeiros passos'];
export function MilestoneSheet({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState('');
  const [date, setDate] = useState(todayIso());
  const { busy, err, run } = useSave();
  return (
    <Sheet title="Novo marco" onClose={onClose}>
      <div className="cr-chips">
        {IDEAS.map((i) => (
          <button key={i} className={`cr-chip${text === i ? ' on' : ''}`} onClick={() => setText(i)}>
            {i}
          </button>
        ))}
      </div>
      <label className="cr-fl">O que aconteceu</label>
      <input className="cr-inp" value={text} maxLength={120} placeholder="ex.: Riu alto pela primeira vez" onChange={(e) => setText(e.target.value)} />
      <label className="cr-fl">Quando</label>
      <DateField value={date} onChange={setDate} max={todayIso()} />
      {err && <p className="cr-err">{err}</p>}
      <button className="cr-go" disabled={busy || !text.trim()} onClick={() => run(() => post('/api/luiza/milestones', { date, text }), onClose)}>
        Guardar
      </button>
    </Sheet>
  );
}

/* ---------------- Nasceu! ---------------- */
export function BirthSheet({ onClose }: { onClose: () => void }) {
  const st = useLuiza((s) => s.status);
  const b = st?.profile.birth;
  const [date, setDate] = useState(b?.date ?? todayIso());
  const [time, setTime] = useState(b?.time ?? '');
  const [w, setW] = useState(b?.weight ? String(b.weight).replace('.', ',') : '');
  const [l, setL] = useState(b?.length ? String(b.length).replace('.', ',') : '');
  const [h, setH] = useState(b?.head ? String(b.head).replace('.', ',') : '');
  const { busy, err, run } = useSave();
  return (
    <Sheet title={b ? 'Nascimento' : 'Ela nasceu!'} onClose={onClose}>
      <div className="cr-g2">
        <div>
          <label className="cr-fl">Dia</label>
          <DateField value={date} onChange={setDate} max={todayIso()} />
        </div>
        <div>
          <label className="cr-fl">Hora</label>
          <TimeField value={time} onChange={setTime} />
        </div>
      </div>
      <div className="lz-g3">
        <div>
          <label className="cr-fl">Peso (kg)</label>
          <input className="cr-inp" inputMode="decimal" value={w} placeholder="3,2" onChange={(e) => setW(e.target.value)} />
        </div>
        <div>
          <label className="cr-fl">Altura (cm)</label>
          <input className="cr-inp" inputMode="decimal" value={l} placeholder="49" onChange={(e) => setL(e.target.value)} />
        </div>
        <div>
          <label className="cr-fl">Cabeça (cm)</label>
          <input className="cr-inp" inputMode="decimal" value={h} placeholder="34" onChange={(e) => setH(e.target.value)} />
        </div>
      </div>
      {err && <p className="cr-err">{err}</p>}
      <button className="cr-go" disabled={busy || !date} onClick={() => run(() => put('/api/luiza/birth', { birth: { date, time: time || null, weight: decNum(w), length: decNum(l), head: decNum(h) } }), onClose)}>
        Salvar
      </button>
      {b && (
        <button className="cr-ghost danger" disabled={busy} onClick={() => run(() => put('/api/luiza/birth', { birth: null }), onClose)}>
          Desfazer (voltar para a gestação)
        </button>
      )}
      <p className="cr-note">Com a data, as vacinas, os testes dos primeiros dias e o prazo do plano ganham datas.</p>
    </Sheet>
  );
}

/* ---------------- Ajustes do app ---------------- */
interface Sensor {
  id: string;
  name: string;
  value: string;
}
/** “Câmera Quarto Luiza Temperatura” → “Câmera Quarto Luiza” */
const sg = (n: string) => n.replace(/\s*(temperatura|temperature|temp)\s*$/i, '');
export function SettingsSheet({ onClose, inApp }: { onClose: () => void; inApp?: boolean }) {
  const st = useLuiza((s) => s.status);
  const [due, setDue] = useState(st?.profile.due ?? '');
  const [sensors, setSensors] = useState<{ temp: Sensor[]; hum: Sensor[]; suggest?: { temp: string; hum: string | null; name: string } | null } | null>(null);
  const { busy, err, run } = useSave();
  const cams = useCameras((x) => x.cameras);
  useEffect(() => {
    void useCameras.getState().load();
    void api<NonNullable<typeof sensors>>('/api/luiza/sensors')
      .then(setSensors)
      .catch(() => setSensors({ temp: [], hum: [] }));
  }, []);
  if (!st) return null;
  const setRoom = (k: 'temp' | 'hum', v: string) => run(() => put('/api/luiza/room', { ...st.room, [k]: v || null })).then(() => void useLuiza.getState().loadRoom());
  return (
    <Sheet title="Ajustes" onClose={onClose}>
      <label className="cr-fl">Quem usa este aparelho</label>
      <RolePick role={st.myRole} />
      {!st.profile.birth && (
        <>
          <label className="cr-fl">Data prevista do parto</label>
          <DateField value={due} onChange={(v) => (setDue(v), void run(() => put('/api/luiza/profile', { due: v || null })))} />
        </>
      )}
      {sensors?.suggest && sensors.suggest.temp !== st.room.temp && (
        <button
          type="button"
          className="cr-go"
          style={{ marginTop: 12 }}
          onClick={() => {
            const sg = sensors.suggest!;
            void run(() => put('/api/luiza/room', { temp: sg.temp, hum: sg.hum })).then(() => void useLuiza.getState().loadRoom());
          }}
        >
          Usar {sg(sensors.suggest.name)}
        </button>
      )}
      <label className="cr-fl">Câmera do quarto</label>
      <select
        className="cr-inp"
        value={st.room.camera ?? ''}
        onChange={(e) => void run(() => put('/api/luiza/camera', { camera: e.target.value || null })).then(() => void useLuiza.getState().loadRoom())}
      >
        <option value="">Nenhuma</option>
        {cams?.map((c) => (
          <option key={c.entityId} value={c.entityId}>
            {c.name}
          </option>
        ))}
      </select>
      <label className="cr-fl">Sensor de temperatura do quarto</label>
      <select className="cr-inp" value={st.room.temp ?? ''} onChange={(e) => void setRoom('temp', e.target.value)}>
        <option value="">Nenhum</option>
        {sensors?.temp.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name} ({s.value} °C)
          </option>
        ))}
      </select>
      <label className="cr-fl">Sensor de umidade do quarto</label>
      <select className="cr-inp" value={st.room.hum ?? ''} onChange={(e) => void setRoom('hum', e.target.value)}>
        <option value="">Nenhum</option>
        {sensors?.hum.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name} ({s.value}%)
          </option>
        ))}
      </select>
      <div style={{ marginTop: 12 }}>
        <Check
          on={st.profile.lunaAccess}
          onClick={() => void run(() => put('/api/luiza/profile', { lunaAccess: !st.profile.lunaAccess }))}
          title="A Luna pode ver e anotar"
          sub="Por voz e no chat (a pergunta passa pela IA na nuvem). Desligado, os dados ficam só neste app."
        />
      </div>
      {err && <p className="cr-err">{err}</p>}
      {busy && <p className="cr-note">Salvando…</p>}
      {inApp && (
        <>
          <label className="cr-fl" style={{ marginTop: 16 }}>
            Fundo
          </label>
          <LiveBgSettings inCarApp appName="Luiza" />
        </>
      )}
    </Sheet>
  );
}

export function RolePick({ role, big }: { role: Role | null; big?: boolean }) {
  const { busy, err, run } = useSave();
  return (
    <>
      <div className={big ? 'lz-roles' : 'cr-chips'}>
        {(
          [
            ['mamae', 'Mamãe'],
            ['papai', 'Papai'],
          ] as [Role, string][]
        ).map(([k, label]) => (
          <button key={k} disabled={busy} className={big ? `cr-btn${role === k ? ' on' : ''}` : `cr-chip${role === k ? ' on' : ''}`} onClick={() => run(() => put('/api/luiza/role', { role: k }))}>
            {label}
          </button>
        ))}
      </div>
      {err && <p className="cr-err">{err}</p>}
    </>
  );
}

export const firstDayDone = (key: string, done: string | null) => put(`/api/luiza/first/${key}`, { date: done ? null : todayIso() });
export const toggleDone = (col: 'questions' | 'bag' | 'agenda', id: string, done: boolean) => put(`/api/luiza/${col}/${id}/done`, { done });
export const removeItem = (col: string, id: string) => del(`/api/luiza/${col}/${id}`);
export { brDay };
