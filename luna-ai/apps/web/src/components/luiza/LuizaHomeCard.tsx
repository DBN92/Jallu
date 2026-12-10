import { lazy, Suspense, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ago, dec, hhmm, hm, useLuiza, type LogKind, type LuizaStatus } from '../../stores/luiza';

// As janelas de registro só são baixadas quando alguém toca num botão
const AgendaSheet = lazy(() => import('./LuizaSheets').then((m) => ({ default: m.AgendaSheet })));
const QuestionSheet = lazy(() => import('./LuizaSheets').then((m) => ({ default: m.QuestionSheet })));
const LogSheet = lazy(() => import('./LuizaSheets').then((m) => ({ default: m.LogSheet })));

const WEEK = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

/** “consulta sáb 9h”, “exame amanhã 14h30” */
function nextAgenda(st: LuizaStatus) {
  const a = st.agenda.find((x) => !x.done && x.daysLeft >= 0);
  if (!a) return null;
  const what = a.kind === 'outro' ? a.title.toLowerCase() : a.kind;
  const day = a.daysLeft === 0 ? 'hoje' : a.daysLeft === 1 ? 'amanhã' : a.daysLeft < 7 ? WEEK[new Date(`${a.date}T12:00:00`).getDay()] : `${a.date.slice(8, 10)}/${a.date.slice(5, 7)}`;
  return { text: `${what} ${day}${a.time ? ` ${hm(a.time)}` : ''}`, soon: a.daysLeft <= 1 };
}

/** Linha de destaque depois do nascimento: remédio, vacina chegando ou próxima consulta */
function babyAlert(st: LuizaStatus): { text: string; cls: string } | null {
  const med = st.meds
    .filter((m) => m.active && m.nextAt)
    .sort((a, b) => a.nextAt!.localeCompare(b.nextAt!))[0];
  if (med) {
    const late = Date.parse(med.nextAt!) - Date.now();
    const at = new Date(med.nextAt!);
    const tomorrow = at.toDateString() !== new Date().toDateString() && late > 0;
    return { text: tomorrow ? `${med.name.length <= 8 ? med.name : 'remédio'} amanhã` : `${med.name.length <= 8 ? med.name : 'remédio'} às ${hm(hhmm(med.nextAt!))}`, cls: late < 30 * 60_000 ? 'warn' : '' };
  }
  const vac = st.vaccines.find((v) => v.who === 'bebe' && (v.level === 'late' || v.level === 'warn'));
  if (vac) return { text: `vacina ${vac.when}`, cls: vac.level === 'late' ? 'err' : 'warn' };
  const ag = nextAgenda(st);
  return ag ? { text: ag.text, cls: ag.soon ? 'on' : '' } : null;
}

function Ring({ pct, big, small }: { pct: number; big: string; small: string }) {
  const c = 2 * Math.PI * 23;
  return (
    <span className="lzh-ring">
      <svg viewBox="0 0 52 52" aria-hidden>
        <circle cx="26" cy="26" r="23" stroke="rgba(255,255,255,.1)" strokeWidth="4" fill="none" />
        <circle cx="26" cy="26" r="23" stroke="#7dd3fc" strokeWidth="4" fill="none" strokeLinecap="round" strokeDasharray={`${(c * Math.max(0.02, Math.min(1, pct))).toFixed(1)} ${c.toFixed(1)}`} />
      </svg>
      <span>
        <b>{big}</b>
        <small>{small}</small>
      </span>
    </span>
  );
}

/** Cartão da Luiza na tela inicial do tablet (coluna da esquerda, embaixo do carro) */
export function LuizaHomeCard() {
  const st = useLuiza((s) => s.status);
  const navigate = useNavigate();
  const [open, setOpen] = useState<null | 'question' | 'agenda' | LogKind>(null);
  useEffect(() => {
    const load = () => document.visibilityState === 'visible' && void useLuiza.getState().load();
    load();
    const t = window.setInterval(load, 10 * 60_000);
    return () => window.clearInterval(t);
  }, []);
  if (!st || st.phase === 'sem_data') return null;

  let ring: { pct: number; big: string; small: string };
  let title = st.profile.name;
  let sub: string;
  let alert: { text: string; cls: string } | null;
  if (st.gestation) {
    const g = st.gestation;
    ring = { pct: g.pct, big: String(Math.max(0, g.daysLeft)), small: g.daysLeft === 1 ? 'dia' : 'dias' };
    sub = `${g.weeks} semanas`;
    const ag = nextAgenda(st);
    const bagLeft = st.bag.filter((b) => !b.done).length;
    alert = g.weeks >= 35 && bagLeft ? { text: `mala: faltam ${bagLeft}`, cls: 'warn' } : ag ? { text: ag.text, cls: ag.soon ? 'on' : '' } : null;
  } else {
    const days = st.age?.days ?? 0;
    const months = Math.floor(days / 30.44);
    ring = days < 31 ? { pct: days / 365, big: String(days), small: days === 1 ? 'dia' : 'dias' } : { pct: days / 365, big: String(months), small: months === 1 ? 'mês' : 'meses' };
    const w = [...st.growth].reverse().find((x) => x.weight != null)?.weight;
    if (w != null) title = `${title} · ${dec(w, 1)} kg`;
    const last = st.today.lastMamada ?? st.logs.find((l) => l.kind === 'mamada') ?? null;
    sub = last ? `mamou ${ago(last.at)}` : (st.age?.text ?? '');
    alert = babyAlert(st);
  }

  return (
    <div className="pn-card pn-vac lzh-card">
      <button className="pn-vac-main" onClick={() => navigate('/luiza')}>
        <Ring {...ring} />
        <span className="pn-vac-txt">
          <b>{title}</b>
          <small>{sub}</small>
          {alert && <em className={alert.cls}>{alert.text}</em>}
        </span>
      </button>
      <span className="pn-vac-btns">
        {st.gestation ? (
          <>
            <button onClick={() => setOpen('agenda')}>Consulta</button>
            <button onClick={() => setOpen('question')}>Pergunta</button>
          </>
        ) : (
          <>
            <button onClick={() => setOpen('mamada')}>Mamada</button>
            <button onClick={() => setOpen('fralda')}>Fralda</button>
          </>
        )}
      </span>
      {open && (
        <Suspense fallback={null}>
          {open === 'question' ? <QuestionSheet onClose={() => setOpen(null)} /> : open === 'agenda' ? <AgendaSheet onClose={() => setOpen(null)} /> : <LogSheet kind={open} onClose={() => setOpen(null)} />}
        </Suspense>
      )}
    </div>
  );
}
