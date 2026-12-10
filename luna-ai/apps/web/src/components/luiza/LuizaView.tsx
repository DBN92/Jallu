import { useEffect, useState, type ReactNode } from 'react';
import { Baby, Check, Droplet, FileText, Luggage, Milk, Moon, Pill, Plus, Star, Stethoscope, Syringe, Thermometer } from 'lucide-react';
import { useLuiza, GROUP_NAME, ago, brDay, dec, hhmm, hm, inDays, longDay, monthShort, pctText, weekDay, type AgendaItem, type BagGroup, type Growth, type GrowthKind, type Level, type LogKind, type LuizaStatus, type Med, type Vaccine } from '../../stores/luiza';
import { GrowthChart } from './GrowthChart';
import { GlucoseCard, GlucoseHistory } from './Glucose';
import { useCameras } from '../../stores/cameras';
import { CameraThumb } from '../CameraPlayer';
import { CameraInfo } from '../CameraInfo';
import { AgendaSheet, BagSheet, BirthSheet, EstimateSheet, GrowthSheet, LogSheet, MedSheet, MilestoneSheet, NewVaccineSheet, QuestionSheet, RolePick, VaccineSheet, firstDayDone, removeItem, toggleDone, useSave } from './LuizaSheets';

export type LuizaSection = 'home' | 'saude' | 'preparar' | 'cresc' | 'marcos' | 'all';
type Open =
  | { k: 'agenda'; item?: AgendaItem; from?: Partial<AgendaItem> }
  | { k: 'question' }
  | { k: 'bag' }
  | { k: 'vaccine'; v: Vaccine }
  | { k: 'newVaccine' }
  | { k: 'growth'; item?: Growth }
  | { k: 'estimate' }
  | { k: 'log'; kind: LogKind; med?: Med }
  | { k: 'med'; med?: Med }
  | { k: 'milestone' }
  | { k: 'birth' }
  | null;

const lv = (l: Level) => (l === 'done' ? 'ok' : l);
const I = 17;

/** Tela da Luiza (app separado no iPhone e página no tablet) */
export function LuizaView({ section }: { section: LuizaSection }) {
  const st = useLuiza((s) => s.status);
  const error = useLuiza((s) => s.error);
  const [open, setOpen] = useState<Open>(null);
  useEffect(() => {
    if (!st) void useLuiza.getState().load();
    void useLuiza.getState().loadRoom();
    const t = setInterval(() => void useLuiza.getState().loadRoom(), 60_000);
    return () => clearInterval(t);
  }, [st]);
  if (!st) return error ? <p className="cr-err">{error}</p> : <p className="cr-empty">Carregando…</p>;
  const baby = st.phase === 'bebe';

  const cards: Record<string, ReactNode> = {
    hero: <Hero st={st} onBirth={() => setOpen({ k: 'birth' })} onSize={() => setOpen({ k: 'estimate' })} />,
    mets: <Mets st={st} setOpen={setOpen} />,
    camera: <CameraCard />,
    today: baby ? <Today st={st} setOpen={setOpen} /> : null,
    meds: baby || st.meds.length ? <Meds st={st} setOpen={setOpen} /> : null,
    agenda: <Agenda st={st} setOpen={setOpen} />,
    questions: <Questions st={st} setOpen={setOpen} />,
    bag: <Bag st={st} setOpen={setOpen} compact={section === 'all'} />,
    vacMae: !baby ? <Vaccines st={st} who="mae" setOpen={setOpen} /> : null,
    vacBebe: <Vaccines st={st} who="bebe" setOpen={setOpen} />,
    first: <FirstDays st={st} />,
    growth: baby ? <GrowthCard st={st} setOpen={setOpen} /> : null,
    milestones: <Milestones st={st} setOpen={setOpen} />,
    // Glicemia: na gestação (ou se mediu nas últimas 2 semanas)
    glucose: showGlu(st) ? <GlucoseCard st={st} /> : null,
    gluHist: showGlu(st) ? <GlucoseHistory st={st} /> : null,
    birth: !baby ? <BirthCard st={st} onBirth={() => setOpen({ k: 'birth' })} /> : null,
  };
  const role = !st.myRole ? (
    <div className="cr-card lz-ask">
      <div className="cr-label">Quem está usando este aparelho?</div>
      <p className="cr-note" style={{ marginTop: 0 }}>
        Escolha só uma vez. Aparece em cada registro (“dei o remédio · Papai”), e o outro celular fica com o outro nome sozinho.
      </p>
      <RolePick role={null} big />
    </div>
  ) : null;

  let body: ReactNode;
  if (section === 'all') {
    body = (
      <>
        {role}
        <div className="lz-tgrid">
          <div className="lz-c1">
            {cards.hero}
            {cards.mets}
            {cards.camera}
            {baby && cards.today}
          </div>
          {cards.glucose}
          {cards.gluHist}
          {baby ? cards.growth : cards.agenda}
          {baby ? cards.vacBebe : cards.bag}
          {baby ? cards.agenda : cards.questions}
          {baby ? cards.meds : cards.vacMae}
        </div>
      </>
    );
  } else {
    const order: Record<Exclude<LuizaSection, 'all'>, string[]> = {
      home: baby ? ['mets', 'glucose', 'camera', 'today', 'meds', 'agenda', 'questions'] : ['hero', 'glucose', 'mets', 'camera', 'agenda', 'questions'],
      saude: baby ? ['vacBebe', 'meds', 'agenda', 'first', 'gluHist'] : ['gluHist', 'vacMae', 'agenda', 'vacBebe'],
      preparar: ['bag', 'first', 'birth'],
      cresc: ['growth'],
      marcos: ['milestones'],
    };
    body = (
      <div className="lz-stack">
        {section === 'home' && role}
        {order[section].map((k) => (cards[k] ? <div key={k}>{cards[k]}</div> : null))}
      </div>
    );
  }
  return (
    <>
      {body}
      {open?.k === 'agenda' && <AgendaSheet key={open.item?.id ?? open.from?.date ?? 'novo'} item={open.item} from={open.from} onNext={(from) => setOpen({ k: 'agenda', from })} onClose={() => setOpen(null)} />}
      {open?.k === 'question' && <QuestionSheet onClose={() => setOpen(null)} />}
      {open?.k === 'bag' && <BagSheet onClose={() => setOpen(null)} />}
      {open?.k === 'vaccine' && <VaccineSheet v={open.v} onClose={() => setOpen(null)} />}
      {open?.k === 'newVaccine' && <NewVaccineSheet onClose={() => setOpen(null)} />}
      {open?.k === 'growth' && <GrowthSheet item={open.item} onClose={() => setOpen(null)} />}
      {open?.k === 'estimate' && <EstimateSheet onClose={() => setOpen(null)} />}
      {open?.k === 'log' && <LogSheet kind={open.kind} med={open.med} onClose={() => setOpen(null)} />}
      {open?.k === 'med' && <MedSheet med={open.med} onClose={() => setOpen(null)} />}
      {open?.k === 'milestone' && <MilestoneSheet onClose={() => setOpen(null)} />}
      {open?.k === 'birth' && <BirthSheet onClose={() => setOpen(null)} />}
    </>
  );
}
type SetOpen = (o: Open) => void;
const showGlu = (st: LuizaStatus) => !!st.glucose && (st.phase !== 'bebe' || st.glucose.entries.some((e) => Date.now() - Date.parse(e.at) < 14 * 86_400_000));

/* ---------------- Gestação: contagem e semanas ---------------- */
function Ring({ pct, big, small }: { pct: number; big: string; small: string }) {
  const r = 52;
  const c = 2 * Math.PI * r;
  return (
    <div className="lz-ring">
      <svg viewBox="0 0 118 118">
        <defs>
          <linearGradient id="lz-g">
            <stop offset="0" stopColor="#38bdf8" />
            <stop offset="1" stopColor="#a5f3fc" />
          </linearGradient>
        </defs>
        <circle cx="59" cy="59" r={r} stroke="rgba(255,255,255,.08)" strokeWidth="7" fill="none" />
        <circle cx="59" cy="59" r={r} stroke="url(#lz-g)" strokeWidth="7" fill="none" strokeLinecap="round" strokeDasharray={`${c * pct} ${c}`} transform="rotate(-90 59 59)" style={{ filter: 'drop-shadow(0 0 6px rgba(56,189,248,.6))' }} />
      </svg>
      <div>
        <b>{big}</b>
        <small>{small}</small>
      </div>
    </div>
  );
}
function Hero({ st, onBirth, onSize }: { st: LuizaStatus; onBirth: () => void; onSize: () => void }) {
  const g = st.gestation;
  if (st.phase === 'sem_data')
    return (
      <div className="cr-card">
        <div className="cr-label">Gestação</div>
        <p className="cr-empty">Coloque a data prevista do parto nos ajustes (botão no alto) para começar a contagem.</p>
      </div>
    );
  if (!g) {
    const b = st.profile.birth!;
    return (
      <div className="cr-card">
        <div className="cr-label">
          Nascimento <button onClick={onBirth}>editar</button>
        </div>
        <div className="lz-hero">
          <Ring pct={Math.min(1, (st.age?.days ?? 0) / 365)} big={String(st.age?.days ?? 0)} small="dias de vida" />
          <div className="lz-facts">
            <h2>{st.age?.text}</h2>
            <p>
              Nasceu em <b>{longDay(b.date)}</b>
              {b.time ? ` às ${b.time}` : ''}.
            </p>
            {(b.weight || b.length) && (
              <p>
                {b.weight ? <b>{dec(b.weight, 3)} kg</b> : null}
                {b.weight && b.length ? ' e ' : ''}
                {b.length ? <b>{dec(b.length, 1)} cm</b> : null}.
              </p>
            )}
          </div>
        </div>
      </div>
    );
  }
  const tri = [Math.min(1, (g.weeks * 7 + g.days) / 98), Math.max(0, Math.min(1, (g.weeks * 7 + g.days - 98) / 91)), Math.max(0, Math.min(1, (g.weeks * 7 + g.days - 189) / 91))];
  return (
    <div className="cr-card lz-herocard">
      <div className="cr-label">
        Gestação <i>previsão {longDay(st.profile.due!)}</i>
      </div>
      <div className="lz-hero">
        <Ring pct={g.pct} big={String(Math.max(0, g.daysLeft))} small={g.daysLeft === 1 ? 'dia' : 'dias'} />
        <div className="lz-facts">
          <h2>
            {g.weeks} semanas{g.days ? ` e ${g.days} ${g.days === 1 ? 'dia' : 'dias'}` : ''}
          </h2>
          {g.estimate ? (
            <p>
              No ultrassom de {brDay(g.estimate.date)} ({g.estimate.weeks} sem.):{' '}
              {g.estimate.weight != null && <b>{g.estimate.weight < 1 ? `${Math.round(g.estimate.weight * 1000)} g` : `${dec(g.estimate.weight, 2)} kg`}</b>}
              {g.estimate.weight != null && g.estimate.length != null ? ' e ' : ''}
              {g.estimate.length != null && <b>{dec(g.estimate.length, g.estimate.length % 1 ? 1 : 0)} cm</b>}.
              {g.size && <small className="lz-avg"> Média para {g.weeks} semanas: {dec(g.size.kg, 1)} kg e {g.size.cm} cm.</small>}
            </p>
          ) : (
            g.size && (
              <p>
                Do tamanho de {g.size.like}: em média <b>{dec(g.size.kg, 1)} kg</b> e <b>{g.size.cm} cm</b>.
              </p>
            )
          )}
          <button type="button" className="lz-sizebtn" onClick={onSize}>
            {g.estimate ? 'Editar peso e tamanho' : '+ Peso e tamanho do ultrassom'}
          </button>
          <p>{g.tip}</p>
        </div>
      </div>
      <div>
        <div className="lz-tri">
          {tri.map((p, i) => (
            <span key={i}>
              <i style={{ width: `${p * 100}%` }} />
            </span>
          ))}
        </div>
        <div className="lz-tri-l">
          <span>1º tri</span>
          <span>2º tri</span>
          <span>3º tri{g.weeks >= 28 ? ' · reta final' : ''}</span>
        </div>
      </div>
    </div>
  );
}

/* ---------------- Números do resumo ---------------- */
function Met({ label, value, unit, sub, pct, level, onClick }: { label: string; value: string; unit?: string; sub: string; pct?: number; level?: string; onClick?: () => void }) {
  return (
    <button className="cr-met" onClick={onClick}>
      <small>{label}</small>
      <b>
        {value}
        {unit && <em>{unit}</em>}
      </b>
      {pct != null && (
        <span className={`cr-bar ${level ?? ''}`}>
          <i style={{ width: `${Math.round(pct * 100)}%` }} />
        </span>
      )}
      <span>{sub}</span>
    </button>
  );
}
/** A câmera do quarto (a mesma da tela Câmeras): imagem, o que o aparelho informa e toque para ver ao vivo */
function CameraCard() {
  const id = useLuiza((s) => s.status?.room.camera ?? s.room?.camera ?? null);
  const cams = useCameras((s) => s.cameras);
  useEffect(() => {
    if (!id) return;
    void useCameras.getState().load();
    const t = setInterval(() => void useCameras.getState().load(), 30_000);
    return () => clearInterval(t);
  }, [id]);
  const cam = id ? cams?.find((c) => c.entityId === id) : undefined;
  if (!cam) return null;
  return (
    <button type="button" className="cr-card lz-cam" onClick={() => useCameras.getState().open([cam.entityId])}>
      <div className="cr-label">
        <span>Câmera · {cam.name}</span>
        <span className="lz-cam-st">{cam.platform === 'web' ? 'abre no site' : !cam.available ? 'offline' : 'ver ao vivo'}</span>
      </div>
      <div className="lz-cam-v">
        <CameraThumb camera={cam} className="aspect-video w-full" everyMs={6000} />
      </div>
      {cam.info && <CameraInfo info={cam.info} compact />}
    </button>
  );
}
function RoomMet() {
  const room = useLuiza((s) => s.room);
  const cfg = useLuiza((s) => s.status?.room);
  const name = useLuiza((s) => s.status?.profile.name);
  if (!cfg?.temp && !cfg?.hum) return <Met label={`Quarto da ${name}`} value="–" sub="escolha o sensor nos ajustes" />;
  return <Met label={`Quarto da ${name}`} value={room?.temp != null ? dec(room.temp, 1) : '–'} unit={room?.temp != null ? '°C' : undefined} sub={room?.hum != null ? `umidade ${Math.round(room.hum)}%` : 'sem umidade'} />;
}
function Mets({ st, setOpen }: { st: LuizaStatus; setOpen: SetOpen }) {
  if (st.phase === 'bebe') {
    const last = [...st.growth].reverse();
    const w = last.find((g) => g.weight != null);
    const l = last.find((g) => g.length != null);
    const m = st.today.lastMamada;
    return (
      <div className="cr-mets lz-mets">
        <Met label={w ? `Peso · ${brDay(w.date)}` : 'Peso'} value={w ? dec(w.weight, w.weight! < 10 ? 2 : 1) : '–'} unit={w ? 'kg' : undefined} sub={w ? (pctText(w.pWeight) ?? '') : 'anote na próxima consulta'} />
        <Met label={l ? `Altura · ${brDay(l.date)}` : 'Altura'} value={l ? dec(l.length, 1) : '–'} unit={l ? 'cm' : undefined} sub={l ? (pctText(l.pLength) ?? '') : '–'} />
        <Met label="Última mamada" value={m ? ago(m.at) : '–'} sub={m ? `${m.detail ?? ''}${m.value ? ` · ${m.value} min` : ''}` || hhmm(m.at) : 'toque em Mamada'} />
        <RoomMet />
      </div>
    );
  }
  const next = st.agenda.find((a) => !a.done && a.daysLeft >= 0 && a.kind === 'consulta') ?? st.agenda.find((a) => !a.done && a.daysLeft >= 0);
  const bagDone = st.bag.filter((b) => b.done).length;
  const mae = st.vaccines.filter((v) => v.who === 'mae');
  const maeDone = mae.filter((v) => v.level === 'done').length;
  const pend = mae.find((v) => v.level === 'warn');
  return (
    <div className="cr-mets lz-mets">
      <Met
        label="Próxima consulta"
        value={next ? String(Number(next.date.slice(8, 10))) : '–'}
        unit={next ? monthShort(next.date) : undefined}
        sub={next ? `${cap(next.title.replace(/^Consulta\s*/i, '')) || 'Consulta'}${next.time ? ` · ${hm(next.time)}` : ''}` : 'toque para marcar'}
        onClick={() => setOpen(next ? { k: 'agenda', item: next } : { k: 'agenda' })}
      />
      <Met label="Mala da maternidade" value={String(bagDone)} unit={`/${st.bag.length}`} sub={bagDone === st.bag.length ? 'tudo pronto' : `${st.bag.length - bagDone} ${st.bag.length - bagDone === 1 ? 'item faltando' : 'itens faltando'}`} pct={st.bag.length ? bagDone / st.bag.length : 0} level={bagDone === st.bag.length ? '' : 'warn'} />
      <Met label="Vacinas da mãe" value={String(maeDone)} unit={`/${mae.length}`} sub={pend ? `falta a ${pend.name.split(' ')[0]}` : maeDone === mae.length ? 'em dia' : 'nenhuma pendente agora'} pct={mae.length ? maeDone / mae.length : 0} level={pend ? 'warn' : ''} />
      <RoomMet />
    </div>
  );
}

/* ---------------- Hoje (bebê) ---------------- */
function Today({ st, setOpen }: { st: LuizaStatus; setOpen: SetOpen }) {
  const h = Math.floor(st.today.sonoMin / 60);
  const m = st.today.sonoMin % 60;
  const f = st.today.lastFebre;
  return (
    <div className="cr-card">
      <div className="cr-label">
        Hoje <button onClick={() => setOpen({ k: 'log', kind: 'febre' })}>+ Febre</button>
      </div>
      <div className="lz-day">
        <button onClick={() => setOpen({ k: 'log', kind: 'mamada' })}>
          <Milk size={I} />
          <b>{st.today.mamadas}</b>
          <small>mamadas</small>
        </button>
        <button onClick={() => setOpen({ k: 'log', kind: 'fralda' })}>
          <Droplet size={I} />
          <b>{st.today.fraldas}</b>
          <small>fraldas</small>
        </button>
        <button onClick={() => setOpen({ k: 'log', kind: 'sono' })}>
          <Moon size={I} />
          <b>{h ? `${h}h${m ? String(m).padStart(2, '0') : ''}` : `${m}min`}</b>
          <small>de sono</small>
        </button>
      </div>
      {f && (
        <p className="cr-note">
          <Thermometer size={13} style={{ display: 'inline', verticalAlign: '-2px', color: '#fca5a5' }} /> Febre: <b>{dec(f.value, 1)} °C</b> {ago(f.at)}
          {f.by ? ` · ${f.by}` : ''}
        </p>
      )}
      <p className="cr-note" style={{ marginTop: 8 }}>
        Toque para anotar. A Luna também anota: “Luna, ela mamou agora no peito direito”.
      </p>
    </div>
  );
}

/* ---------------- Remédios ---------------- */
function Meds({ st, setOpen }: { st: LuizaStatus; setOpen: SetOpen }) {
  const act = st.meds.filter((m) => m.active);
  return (
    <div className="cr-card">
      <div className="cr-label">
        Remédios <button onClick={() => setOpen({ k: 'med' })}>+ Novo</button>
      </div>
      {st.meds.length === 0 && <p className="cr-empty">Nenhum. Cadastre com a dose e o intervalo que o pediatra passar: os dois iPhones lembram na hora.</p>}
      {[...act, ...st.meds.filter((m) => !m.active)].map((m) => {
        const late = m.active && m.nextAt != null && Date.parse(m.nextAt) <= Date.now();
        return (
          <div key={m.id} className="cr-row lz-medrow">
            <span className={`cr-ic ${late ? 'warn' : 'ok'}`}>
              <Pill size={I} />
            </span>
            <button style={{ minWidth: 0, textAlign: 'left' }} onClick={() => setOpen({ k: 'med', med: m })}>
              <p>
                {m.name}
                {m.dose ? ` · ${m.dose}` : ''}
              </p>
              <small>{!m.active ? 'parado' : m.lastAt ? `última ${when(m.lastAt)}${late ? ' · já pode a próxima' : ` · próxima ${when(m.nextAt!)}`}` : `a cada ${m.everyHours}h`}</small>
            </button>
            {m.active ? (
              <button className="cr-chip on" onClick={() => setOpen({ k: 'log', kind: 'remedio', med: m })}>
                Dei
              </button>
            ) : (
              <b />
            )}
          </div>
        );
      })}
    </div>
  );
}

/* ---------------- Próximos (consultas, exames…) ---------------- */
function Agenda({ st, setOpen }: { st: LuizaStatus; setOpen: SetOpen }) {
  const up = st.agenda.filter((a) => !a.done && a.daysLeft >= 0);
  const past = st.agenda.filter((a) => a.done || a.daysLeft < 0).slice(-3).reverse();
  const nextVac = st.vaccines.find((v) => (st.phase === 'bebe' ? v.who === 'bebe' : v.who === 'mae') && (v.level === 'warn' || v.level === 'late'));
  const g = st.gestation;
  const bagLeft = st.bag.filter((b) => !b.done).length;
  return (
    <div className="cr-card">
      <div className="cr-label">
        Consultas e exames <button onClick={() => setOpen({ k: 'agenda' })}>+ Marcar</button>
      </div>
      {up.map((a) => (
        <button key={a.id} className="cr-row" onClick={() => setOpen({ k: 'agenda', item: a })}>
          <span className={`cr-ic ${a.daysLeft <= 1 ? 'warn' : 'ok'}`}>{a.kind === 'exame' ? <FileText size={I} /> : <Stethoscope size={I} />}</span>
          <span style={{ minWidth: 0 }}>
            <p>{a.title}</p>
            <small>
              {weekDay(a.date)}
              {a.time ? ` · ${hm(a.time)}` : ''}
              {a.place ? ` · ${a.place}` : ''}
            </small>
          </span>
          <b className={a.daysLeft <= 1 ? 'warn' : ''}>{inDays(a.daysLeft)}</b>
        </button>
      ))}
      {nextVac && (
        <button className="cr-row" onClick={() => setOpen({ k: 'vaccine', v: nextVac })}>
          <span className={`cr-ic ${lv(nextVac.level)}`}>
            <Syringe size={I} />
          </span>
          <span style={{ minWidth: 0 }}>
            <p>Vacina {nextVac.name}</p>
            <small>{nextVac.who === 'mae' ? `da mãe · ${nextVac.when}` : nextVac.when}</small>
          </span>
          <b className={lv(nextVac.level)}>{nextVac.level === 'late' ? 'atrasada' : 'pendente'}</b>
        </button>
      )}
      {g && bagLeft > 0 && (
        <div className="cr-row">
          <span className={`cr-ic ${g.weeks >= 34 ? 'warn' : 'ok'}`}>
            <Luggage size={I} />
          </span>
          <span style={{ minWidth: 0 }}>
            <p>Mala pronta</p>
            <small>ideal até 36 semanas · faltam {bagLeft}</small>
          </span>
          <b className={g.weeks >= 34 ? 'warn' : ''}>{Math.max(0, 36 * 7 - (g.weeks * 7 + g.days))} dias</b>
        </div>
      )}
      {!up.length && (
        <>
          <p className="cr-empty">Nenhuma consulta marcada. Também dá para contar para a Luna: “consulta pré-natal dia 12 às 9h”.</p>
          <button className="cr-go lz-mark" onClick={() => setOpen({ k: 'agenda' })}>
            Marcar consulta
          </button>
        </>
      )}
      {past.length > 0 && (
        <details className="lz-past">
          <summary>Anteriores</summary>
          {past.map((a) => (
            <button key={a.id} className="cr-hist" onClick={() => setOpen({ k: 'agenda', item: a })}>
              <span>{brDay(a.date)}</span>
              <span className="cr-one">
                {a.title}
                {a.note ? <small>{a.note}</small> : null}
              </span>
              <b>{a.done ? <Check size={14} /> : ''}</b>
            </button>
          ))}
        </details>
      )}
    </div>
  );
}

/* ---------------- Perguntas para a consulta ---------------- */
function Box({ on }: { on: boolean }) {
  return <span className={`lz-box${on ? ' on' : ''}`}>{on && <Check size={13} strokeWidth={2.6} />}</span>;
}
function Questions({ st, setOpen }: { st: LuizaStatus; setOpen: SetOpen }) {
  const { run } = useSave();
  const open = st.questions.filter((q) => !q.done);
  const done = st.questions.filter((q) => q.done).slice(0, 3);
  return (
    <div className="cr-card">
      <div className="cr-label">
        Perguntas para a consulta <button onClick={() => setOpen({ k: 'question' })}>+ Nova</button>
      </div>
      {[...open, ...done].map((q) => (
        <div key={q.id} className={`lz-q${q.done ? ' done' : ''}`}>
          <button className="lz-qb" onClick={() => void run(() => toggleDone('questions', q.id, !q.done))} aria-label={q.done ? 'Desmarcar' : 'Respondida'}>
            <Box on={q.done} />
          </button>
          <span style={{ minWidth: 0, flex: 1 }}>
            <span className="lz-t">{q.text}</span>
            <small>
              {q.by ? `anotada por ${q.by}` : 'anotada'} · {brDay(q.at.slice(0, 10))}
            </small>
          </span>
          {q.done && (
            <button className="lz-del" onClick={() => void run(() => removeItem('questions', q.id))} aria-label="Apagar">
              ✕
            </button>
          )}
        </div>
      ))}
      {!st.questions.length && <p className="cr-empty">Nenhuma ainda.</p>}
      <p className="cr-note" style={{ marginTop: 8 }}>
        “Luna, pergunta pra {st.phase === 'bebe' ? 'pediatra' : 'obstetra'} se {st.phase === 'bebe' ? 'pode dar água' : 'pode tomar café'}” já anota aqui.
      </p>
    </div>
  );
}

/* ---------------- Mala da maternidade ---------------- */
function Bag({ st, setOpen, compact }: { st: LuizaStatus; setOpen: SetOpen; compact?: boolean }) {
  const { run } = useSave();
  const done = st.bag.filter((b) => b.done).length;
  const groups = Object.keys(GROUP_NAME) as BagGroup[];
  const item = (b: LuizaStatus['bag'][number]) => (
    <button key={b.id} className={`lz-q${b.done ? ' done' : ''}`} onClick={() => void run(() => toggleDone('bag', b.id, !b.done))}>
      <Box on={b.done} />
      <span style={{ minWidth: 0, flex: 1, textAlign: 'left' }}>
        <span className="lz-t">{b.text}</span>
        {b.done && b.by ? <small>{b.by}</small> : null}
      </span>
    </button>
  );
  return (
    <div className="cr-card">
      <div className="cr-label">
        Mala da maternidade <i>{done} de {st.bag.length}</i>
      </div>
      <span className={`cr-bar${done === st.bag.length ? '' : ' warn'}`}>
        <i style={{ width: `${st.bag.length ? (done / st.bag.length) * 100 : 0}%` }} />
      </span>
      {compact ? (
        <>
          <div className="lz-sec">{done === st.bag.length ? 'Tudo pronto' : 'Faltando'}</div>
          {st.bag
            .filter((b) => !b.done)
            .slice(0, 5)
            .map(item)}
        </>
      ) : (
        groups.map((g) => {
          const list = st.bag.filter((b) => b.group === g);
          if (!list.length) return null;
          return (
            <div key={g}>
              <div className="lz-sec">
                {GROUP_NAME[g]}{' '}
                <span>
                  {list.filter((b) => b.done).length} de {list.length}
                </span>
              </div>
              {list.map(item)}
            </div>
          );
        })
      )}
      {!compact && (
        <button className="cr-ghost" onClick={() => setOpen({ k: 'bag' })}>
          <Plus size={15} style={{ display: 'inline', verticalAlign: '-3px' }} /> Pôr um item
        </button>
      )}
    </div>
  );
}

/* ---------------- Vacinas ---------------- */
function Vaccines({ st, who, setOpen }: { st: LuizaStatus; who: 'mae' | 'bebe'; setOpen: SetOpen }) {
  const [all, setAll] = useState(false);
  const list = st.vaccines.filter((v) => v.who === who);
  const done = list.filter((v) => v.level === 'done').length;
  // Bebê: mostra as próximas (e as atrasadas); o resto fica em “ver todas”
  const pending = list.filter((v) => v.level !== 'done');
  const shown = who === 'mae' || all ? list : [...pending.slice(0, 4), ...list.filter((v) => v.level === 'done').slice(-2)];
  return (
    <div className="cr-card">
      <div className="cr-label">
        {who === 'mae' ? 'Vacinas da mãe' : `Vacinas da ${st.profile.name}`}{' '}
        <i>
          {who === 'bebe' && st.phase !== 'bebe' ? 'calendário do SUS' : `${done} de ${list.length}`}
        </i>
      </div>
      {shown.map((v) => (
        <button key={v.id} className="cr-row" onClick={() => setOpen({ k: 'vaccine', v })}>
          <span className={`cr-ic ${lv(v.level)}`}>
            <Syringe size={I} />
          </span>
          <span style={{ minWidth: 0 }}>
            <p>{v.name}</p>
            <small>{vacSub(v)}</small>
          </span>
          <b className={lv(v.level)}>{vacRight(v)}</b>
        </button>
      ))}
      <div className="lz-foot">
        {who === 'bebe' && list.length > shown.length && <button onClick={() => setAll(true)}>Ver todas ({list.length})</button>}
        <button onClick={() => setOpen({ k: 'newVaccine' })}>+ Outra vacina</button>
      </div>
      <p className="cr-note">Calendário do SUS. Confira com a caderneta e com {who === 'mae' ? 'a obstetra' : 'o pediatra'}.</p>
    </div>
  );
}

/* ---------------- Primeiros dias ---------------- */
function FirstDays({ st }: { st: LuizaStatus }) {
  const { run } = useSave();
  const born = !!st.profile.birth;
  return (
    <div className="cr-card">
      <div className="cr-label">Primeiros dias da {st.profile.name}</div>
      {st.firstDays.map((f) => (
        <button key={f.key} className="cr-row" disabled={!born} onClick={() => void run(() => firstDayDone(f.key, f.done))}>
          <span className={`cr-ic ${lv(f.level)}`}>{f.done ? <Check size={I} /> : f.key === 'vac' ? <Syringe size={I} /> : f.key === 'certidao' || f.key === 'plano' ? <FileText size={I} /> : f.key === 'pezinho' ? <Droplet size={I} /> : <Stethoscope size={I} />}</span>
          <span style={{ minWidth: 0 }}>
            <p>{f.name}</p>
            <small>{f.when}</small>
          </span>
          <b className={lv(f.level)}>{f.done ? 'feito' : f.dueDate ? `até ${brDay(f.dueDate)}` : ''}</b>
        </button>
      ))}
      <p className="cr-note" style={{ marginTop: 8 }}>
        {born ? 'Toque para marcar como feito.' : 'As datas começam a contar sozinhas quando vocês registrarem o nascimento.'}
      </p>
    </div>
  );
}

function BirthCard({ st, onBirth }: { st: LuizaStatus; onBirth: () => void }) {
  return (
    <div className="cr-card lz-borncard">
      <Baby size={26} />
      <div>
        <b>{st.profile.name} nasceu?</b>
        <p>Registre o dia, a hora e as medidas: o app passa para a fase bebê.</p>
      </div>
      <button className="cr-go" style={{ marginTop: 0 }} onClick={onBirth}>
        Registrar o nascimento
      </button>
    </div>
  );
}

/* ---------------- Crescimento ---------------- */
function GrowthCard({ st, setOpen }: { st: LuizaStatus; setOpen: SetOpen }) {
  const [kind, setKind] = useState<GrowthKind>('weight');
  const { run } = useSave();
  const rows = [...st.growth].reverse();
  return (
    <div className="cr-card">
      <div className="cr-label">Crescimento</div>
      <div className="cr-tabs lz-gtabs">
          {(
            [
              ['weight', 'Peso'],
              ['length', 'Altura'],
              ['head', 'Cabeça'],
            ] as [GrowthKind, string][]
          ).map(([k, l]) => (
            <button key={k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>
              {l}
            </button>
          ))}
      </div>
      <GrowthChart kind={kind} growth={st.growth} name={st.profile.name} version={Math.floor((st.age?.days ?? 0) / 30)} />
      <div className="lz-foot">
        <button onClick={() => setOpen({ k: 'growth' })}>+ Nova medida</button>
      </div>
      {rows.slice(0, 6).map((g) => (
        <div key={g.id} className="cr-hist lz-grow">
          <span>{brDay(g.date)}</span>
          <button type="button" className="cr-one lz-edit" onClick={() => setOpen({ k: 'growth', item: g })} aria-label="Editar medida">
            {[g.weight != null && `${dec(g.weight, 2)} kg`, g.length != null && `${dec(g.length, 1)} cm`, g.head != null && `cabeça ${dec(g.head, 1)}`].filter(Boolean).join(' · ')}
            <small>{[pctText(g.pWeight) && `peso: ${pctText(g.pWeight)}`, pctText(g.pLength) && `altura: ${pctText(g.pLength)}`].filter(Boolean).join(' · ') || (g.id === 'nascimento' ? 'nascimento' : '')}</small>
          </button>
          <button className="lz-del" onClick={() => void run(() => removeItem('growth', g.id))} aria-label="Apagar">
            ✕
          </button>
        </div>
      ))}
      <p className="cr-note">Curvas da OMS para meninas, as mesmas da caderneta. O que importa é ela seguir a própria linha; quem avalia é o pediatra.</p>
    </div>
  );
}

/* ---------------- Marcos ---------------- */
function Milestones({ st, setOpen }: { st: LuizaStatus; setOpen: SetOpen }) {
  const { run } = useSave();
  return (
    <div className="cr-card">
      <div className="cr-label">
        Marcos <button onClick={() => setOpen({ k: 'milestone' })}>+ Novo</button>
      </div>
      {st.milestones.map((m) => (
        <div key={m.id} className="cr-row">
          <span className="cr-ic ok">
            <Star size={I} />
          </span>
          <span style={{ minWidth: 0 }}>
            <p>{m.text}</p>
            <small>
              {longDay(m.date)} de {m.date.slice(0, 4)}
              {st.profile.birth ? ` · com ${daysText(st.profile.birth.date, m.date)}` : ''}
              {m.by ? ` · ${m.by}` : ''}
            </small>
          </span>
          <button className="lz-del" onClick={() => void run(() => removeItem('milestones', m.id))} aria-label="Apagar">
            ✕
          </button>
        </div>
      ))}
      {!st.milestones.length && <p className="cr-empty">{st.phase === 'bebe' ? 'Primeiro sorriso, primeira palavra, primeiros passos… guarde aqui com a data.' : 'Também vale para a gestação: primeiro chute, chá de bebê, quarto pronto.'}</p>}
    </div>
  );
}
function daysText(from: string, to: string) {
  const d = Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
  if (d < 31) return `${d} ${d === 1 ? 'dia' : 'dias'}`;
  const m = Math.floor(d / 30.44);
  return m < 24 ? `${m} ${m === 1 ? 'mês' : 'meses'}` : `${Math.floor(m / 12)} anos`;
}

const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
/** “11:00” hoje, “amanhã 11:00” ou “02/04 11:00” */
function when(iso: string) {
  const d = new Date(iso);
  const day = (x: Date) => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`;
  const t = new Date();
  const tm = new Date(t.getTime() + 86_400_000);
  if (day(d) === day(t)) return hhmm(iso);
  if (day(d) === day(tm)) return `amanhã ${hhmm(iso)}`;
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')} ${hhmm(iso)}`;
}
const ageLabel = (days: number) => (days === 0 ? 'ao nascer' : days < 730 ? `${Math.round(days / 30.44)} ${Math.round(days / 30.44) === 1 ? 'mês' : 'meses'}` : `${Math.round(days / 365)} anos`);
/** Linha de baixo da vacina */
function vacSub(v: Vaccine) {
  if (v.level === 'done') return v.when;
  if (v.who === 'mae') return v.when;
  const age = v.ageDays != null ? ageLabel(v.ageDays) : '';
  return [v.note, v.dueDate ? age : null].filter(Boolean).join(' · ');
}
/** Texto curto à direita */
function vacRight(v: Vaccine) {
  if (v.level === 'done') return 'feita';
  if (v.who === 'mae') return v.level === 'warn' ? 'pendente' : 'depois';
  if (v.level === 'late') return 'atrasada';
  if (!v.dueDate) return v.when;
  const n = Math.round((Date.parse(`${v.dueDate}T12:00:00`) - Date.now()) / 86_400_000);
  return n < 0 ? `desde ${brDay(v.dueDate)}` : n <= 30 ? inDays(n) : brDay(v.dueDate);
}
