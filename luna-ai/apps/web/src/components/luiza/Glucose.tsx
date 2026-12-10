import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Camera, PenLine, ScanLine, Settings2, Share2 } from 'lucide-react';
import { api, errorMessage } from '../../services/api';
import { DateField, Sheet as BaseSheet, toJpeg, todayIso } from '../car/CarSheets';
import { Chips, TimeField, useSave } from './LuizaSheets';
import { Toggle } from '../ui';
import { useLuiza, type GluMain, type GluMoment, type GluSettings, type Glucose, type GlucoseStatus, type LuizaStatus } from '../../stores/luiza';

/* Controle glicêmico (diabetes gestacional): registro por foto do aparelho ou digitando */

const MAIN: GluMain[] = ['jejum', 'cafe', 'almoco', 'jantar'];
const SHORT: Record<GluMain, string> = { jejum: 'Jejum', cafe: 'Café', almoco: 'Almoço', jantar: 'Jantar' };
const WEEK = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

export function momentLabel(m: GluMoment, h: 1 | 2) {
  return { jejum: 'Jejum', cafe: `${h}h após café`, almoco: `${h}h após almoço`, jantar: `${h}h após jantar`, dormir: 'Antes de dormir', outro: 'Outro' }[m];
}
export function limitOf(m: GluMoment, s: GluSettings) {
  if (m === 'jejum') return s.fasting;
  if (m === 'cafe' || m === 'almoco' || m === 'jantar') return s.afterHours === 1 ? s.after1h : s.after2h;
  return null;
}
/** Dia da casa (o iPhone está no fuso da casa) */
export const dayOf = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const hhmmOf = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T12:00:00`);
  x.setDate(x.getDate() + n);
  return dayOf(x.toISOString());
};
const dayName = (d: string) => `${WEEK[new Date(`${d}T12:00:00`).getDay()]} ${d.slice(8, 10)}`;

/** Momento provável pela hora (e pelo que já foi medido hoje) */
export function suggestMoment(now: Date, g: GlucoseStatus): GluMoment {
  const h = now.getHours() + now.getMinutes() / 60 - (g.settings.afterHours - 1);
  const done = (m: GluMain) => g.today.some((t) => t.moment === m && t.entry);
  if (!done('jejum') && now.getHours() < 10) return 'jejum';
  if (h < 11.5) return 'cafe';
  if (h < 16.5) return 'almoco';
  if (h < 19) return done('almoco') ? 'outro' : 'almoco';
  if (h < 23) return 'jantar';
  return done('jantar') ? 'dormir' : 'jantar';
}

/** Número de mg/dL digitado (só inteiros de 20 a 600) */
export const gluNum = (s: string) => {
  const n = Number(s.replace(/\D/g, ''));
  return s.trim() && Number.isFinite(n) && n >= 20 && n <= 600 ? n : null;
};

/** Janela com o título “GLICEMIA · AÇÃO” */
function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <BaseSheet title={title} onClose={onClose} module="Glicemia">
      {children}
    </BaseSheet>
  );
}

type Open = { k: 'add'; photo?: boolean } | { k: 'edit'; item: Glucose } | { k: 'settings' } | { k: 'report' } | null;

/** Abre a janela de registro quando o aviso do celular traz ?glicemia=1 */
function useDeepLink(open: () => void) {
  useEffect(() => {
    const u = new URL(window.location.href);
    if (u.searchParams.get('glicemia') !== '1') return;
    u.searchParams.delete('glicemia');
    window.history.replaceState(window.history.state, '', u.pathname + u.search + u.hash);
    open();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

function Sheets({ open, setOpen, g }: { open: Open; setOpen: (s: Open) => void; g: GlucoseStatus }) {
  const close = () => setOpen(null);
  return (
    <>
      {open?.k === 'add' && <GlucoseSheet g={g} photo={open.photo} onClose={close} />}
      {open?.k === 'edit' && <GlucoseSheet g={g} item={open.item} onClose={close} />}
      {open?.k === 'settings' && <GluSettingsSheet s={g.settings} onClose={close} />}
      {open?.k === 'report' && <GluReport g={g} onClose={close} />}
    </>
  );
}

/* ---------------- Início: as medidas de hoje ---------------- */
export function GlucoseCard({ st }: { st: LuizaStatus }) {
  const g = st.glucose;
  const [open, setOpen] = useState<Open>(null);
  useDeepLink(() => setOpen({ k: 'add' }));
  if (!g) return null;
  const s = g.settings;
  const done = g.today.filter((t) => t.entry).length;
  return (
    <div className="cr-card" data-testid="glu-card">
      <div className="gl-head">
        <div className="cr-label">Glicemia · hoje</div>
        <small>
          {done} de {g.today.length} medições
        </small>
      </div>
      <div className="gl-moms">
        {g.today.map((t) => {
          const e = t.entry;
          return (
            <button key={t.moment} className={`gl-m${e ? (e.high ? ' hi' : '') : ' todo'}`} onClick={() => setOpen(e ? { k: 'edit', item: e } : { k: 'add' })}>
              <small>
                {t.label}
                {e ? ` · ${hhmmOf(e.at)}` : ''}
              </small>
              <b>
                {e ? e.value : '—'}
                {e && <em>mg/dL</em>}
              </b>
              <span>
                <i />
                {e ? (e.high ? `acima (meta ${e.limit})` : 'dentro da meta') : t.remindAt ? `lembrete às ${t.remindAt}` : 'ainda não medido'}
              </span>
            </button>
          );
        })}
      </div>
      <div className="gl-goal">
        Metas: jejum &lt; {s.fasting} · {s.afterHours}h após &lt; {s.afterHours === 1 ? s.after1h : s.after2h}
      </div>
      <div className="gl-btns">
        <button className="cr-go" onClick={() => setOpen({ k: 'add', photo: true })}>
          <Camera size={17} strokeWidth={1.8} /> Tirar foto
        </button>
        <button className="cr-ghost" onClick={() => setOpen({ k: 'add' })}>
          <PenLine size={17} strokeWidth={1.8} /> Digitar
        </button>
      </div>
      <Sheets open={open} setOpen={setOpen} g={g} />
    </div>
  );
}

/* ---------------- Saúde: 7 dias ---------------- */
type Row = { day: string; cells: Record<GluMain, Glucose | null> };
export function weekRows(entries: Glucose[], today: string, days = 7): Row[] {
  return Array.from({ length: days }, (_, i) => {
    const day = addDays(today, -i);
    const of = entries.filter((e) => dayOf(e.at) === day);
    return { day, cells: Object.fromEntries(MAIN.map((m) => [m, of.find((e) => e.moment === m) ?? null])) as Row['cells'] };
  });
}

export function GlucoseHistory({ st }: { st: LuizaStatus }) {
  const g = st.glucose;
  const [open, setOpen] = useState<Open>(null);
  const today = todayIso();
  const rows = useMemo(() => (g ? weekRows(g.entries, today) : []), [g, today]);
  if (!g) return null;
  const w = g.week;
  const s = g.settings;
  const after = s.afterHours === 1 ? s.after1h : s.after2h;
  const older = g.entries.filter((e) => dayOf(e.at) < addDays(today, -6) || !MAIN.includes(e.moment as GluMain));
  return (
    <div className="cr-card" data-testid="glu-hist">
      <div className="gl-head">
        <div className="cr-label">Glicemia · 7 dias</div>
        <small>{w.count === 1 ? '1 medição' : `${w.count} medições`}</small>
      </div>
      {w.count === 0 ? (
        <p className="cr-empty" style={{ textAlign: 'left', padding: '10px 0 0' }}>
          Nenhuma medição nos últimos 7 dias. Registre pelo Início (foto do aparelho ou digitando).
        </p>
      ) : (
        <>
          <div className="cr-mets" style={{ marginTop: 10 }}>
            <div className="cr-met">
              <small>Dentro da meta</small>
              <b>
                {w.inTargetPct ?? '–'}
                <em>%</em>
              </b>
              <span className={`cr-bar${w.inTargetPct != null && w.inTargetPct < 70 ? ' warn' : ''}`}>
                <i style={{ width: `${w.inTargetPct ?? 0}%` }} />
              </span>
            </div>
            <div className="cr-met">
              <small>Média em jejum</small>
              <b>
                {w.avgFasting ?? '–'}
                <em>mg/dL</em>
              </b>
              <span>meta &lt; {s.fasting}</span>
            </div>
            <div className="cr-met">
              <small>Média {s.afterHours}h após</small>
              <b>
                {w.avgAfter ?? '–'}
                <em>mg/dL</em>
              </b>
              <span>meta &lt; {after}</span>
            </div>
            <div className="cr-met">
              <small>Acima da meta</small>
              <b>
                {w.above}
                <em>{w.above === 1 ? 'vez' : 'vezes'}</em>
              </b>
              <span>{w.aboveText}</span>
            </div>
          </div>
          <GluChart rows={[...rows].reverse()} s={s} />
          <table className="gl-tab">
            <thead>
              <tr>
                <th>Dia</th>
                {MAIN.map((m) => (
                  <th key={m}>{SHORT[m]}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.day}>
                  <td>{dayName(r.day)}</td>
                  {MAIN.map((m) => {
                    const e = r.cells[m];
                    return (
                      <td key={m} className={e ? (e.high ? 'hi' : '') : 'no'}>
                        {e ? <button onClick={() => setOpen({ k: 'edit', item: e })}>{e.value}</button> : '—'}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {older.length > 0 && (
        <details className="lz-past">
          <summary>Outras medidas ({older.length})</summary>
          {older.slice(0, 60).map((e) => (
            <button key={e.id} className="cr-hist" onClick={() => setOpen({ k: 'edit', item: e })}>
              <span>{`${dayOf(e.at).slice(8, 10)}/${dayOf(e.at).slice(5, 7)}`}</span>
              <span>
                {e.label} · {hhmmOf(e.at)}
                {e.note && <small>{e.note}</small>}
              </span>
              <b style={e.high ? { color: '#fde68a' } : undefined}>{e.value}</b>
            </button>
          ))}
        </details>
      )}
      <div className="gl-btns">
        <button className="cr-go" disabled={!g.entries.length} onClick={() => setOpen({ k: 'report' })}>
          <Share2 size={17} strokeWidth={1.8} /> Relatório
        </button>
        <button className="cr-ghost" onClick={() => setOpen({ k: 'settings' })}>
          <Settings2 size={17} strokeWidth={1.8} /> Metas
        </button>
      </div>
      <Sheets open={open} setOpen={setOpen} g={g} />
    </div>
  );
}

/** Gráfico simples: jejum e o maior valor depois das refeições, com as linhas das metas */
function GluChart({ rows, s }: { rows: Row[]; s: GluSettings }) {
  const after = s.afterHours === 1 ? s.after1h : s.after2h;
  const pts = rows.map((r) => {
    const a = [r.cells.cafe, r.cells.almoco, r.cells.jantar].filter((e): e is Glucose => !!e).map((e) => e.value);
    return { day: r.day, fast: r.cells.jejum?.value ?? null, after: a.length ? Math.max(...a) : null };
  });
  const vals = pts.flatMap((p) => [p.fast, p.after]).filter((v): v is number => v != null);
  const lo = Math.min(70, ...vals.map((v) => Math.floor(v / 10) * 10 - 10));
  const hi = Math.max(after + 20, ...vals.map((v) => Math.ceil(v / 10) * 10 + 10));
  const W = 330;
  const H = 120;
  const y = (v: number) => H - 14 - ((v - lo) / (hi - lo)) * (H - 24);
  const x = (i: number) => 26 + (i * (W - 36)) / Math.max(1, pts.length - 1);
  const line = (k: 'fast' | 'after') =>
    pts
      .map((p, i) => (p[k] != null ? `${x(i)},${y(p[k]!)}` : null))
      .filter(Boolean)
      .join(' ');
  const step = hi - lo > 120 ? 40 : 20;
  const grid: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) grid.push(v);
  return (
    <>
      <svg className="gl-chart" viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Gráfico da glicemia nos últimos 7 dias">
        {grid.map((v) => (
          <g key={v}>
            <line x1="26" x2={W - 10} y1={y(v)} y2={y(v)} stroke="rgba(125,211,252,.08)" />
            <text x="20" y={y(v) + 3} fontSize="9" textAnchor="end" fill="rgba(148,163,184,.8)">
              {v}
            </text>
          </g>
        ))}
        <line x1="26" x2={W - 10} y1={y(after)} y2={y(after)} stroke="rgba(252,211,77,.55)" strokeDasharray="4 4" />
        <line x1="26" x2={W - 10} y1={y(s.fasting)} y2={y(s.fasting)} stroke="rgba(94,234,212,.5)" strokeDasharray="4 4" />
        <polyline points={line('after')} fill="none" stroke="#a5f3fc" strokeWidth="2" />
        <polyline points={line('fast')} fill="none" stroke="#5eead4" strokeWidth="2" />
        {pts.map((p, i) => (
          <g key={p.day}>
            {p.fast != null && <circle cx={x(i)} cy={y(p.fast)} r="2.6" fill={p.fast >= s.fasting ? '#fcd34d' : '#5eead4'} />}
            {p.after != null && <circle cx={x(i)} cy={y(p.after)} r="2.6" fill={p.after >= after ? '#fcd34d' : '#a5f3fc'} />}
            <text x={x(i)} y={H - 1} fontSize="9" textAnchor="middle" fill="rgba(148,163,184,.8)">
              {p.day.slice(8, 10)}
            </text>
          </g>
        ))}
      </svg>
      <div className="gl-leg">
        <span>
          <i style={{ background: '#5eead4' }} />
          Jejum
        </span>
        <span>
          <i style={{ background: '#a5f3fc' }} />
          Maior após refeição
        </span>
        <span>
          <i style={{ background: '#fcd34d' }} />
          Acima da meta
        </span>
      </div>
    </>
  );
}

/* ---------------- Registrar (foto ou digitando) e corrigir ---------------- */
function GlucoseSheet({ g, item, photo, onClose }: { g: GlucoseStatus; item?: Glucose; photo?: boolean; onClose: () => void }) {
  const s = g.settings;
  const now = new Date();
  const [value, setValue] = useState(item ? String(item.value) : '');
  const [moment, setMoment] = useState<GluMoment>(item?.moment ?? suggestMoment(now, g));
  const [date, setDate] = useState(item ? dayOf(item.at) : todayIso());
  const [time, setTime] = useState(item ? hhmmOf(item.at) : hhmmOf(now.toISOString()));
  const [note, setNote] = useState(item?.note ?? '');
  const [shot, setShot] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [read, setRead] = useState<{ ok: boolean; text: string } | null>(null);
  const [source, setSource] = useState<'foto' | 'digitado'>(item?.source ?? 'digitado');
  const { busy, err, run } = useSave();
  const who = useLuiza((x) => x.status?.myRole);
  useEffect(() => () => void (shot && URL.revokeObjectURL(shot)), [shot]);

  const v = gluNum(value);
  const limit = limitOf(moment, s);
  const high = v != null && limit != null && v >= limit;
  const future = date && time ? new Date(`${date}T${time}:00`).getTime() > Date.now() + 5 * 60_000 : false;

  const pick = async (f: File | null) => {
    if (!f) return;
    setShot(URL.createObjectURL(f));
    setReading(true);
    setRead(null);
    try {
      const form = new FormData();
      // A foto vai só para ler o número; não fica guardada em lugar nenhum
      form.append('photo', await toJpeg(f), 'glicosimetro.jpg');
      const r = await api<{ value: number | null }>('/api/luiza/glucose/read', { form });
      if (r.value) {
        setValue(String(r.value));
        setSource('foto');
        setRead({ ok: true, text: `Li ${r.value} mg/dL` });
      } else setRead({ ok: false, text: 'Não consegui ler o número. Digite abaixo.' });
    } catch (e) {
      setRead({ ok: false, text: `Não consegui ler a foto (${errorMessage(e)}). Digite abaixo.` });
    } finally {
      setReading(false);
    }
  };
  const camInput = (
    <input type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={(e) => void pick(e.target.files?.[0] ?? null)} />
  );

  const save = () => {
    const body = { value: v, moment, note: note.trim() || null, at: new Date(`${date}T${time}:00`).toISOString() };
    return run(() => (item ? api<LuizaStatus>(`/api/luiza/glucose/${item.id}`, { method: 'PUT', body }) : api<LuizaStatus>('/api/luiza/glucose', { body: { ...body, source } })), onClose);
  };
  const opts: [GluMoment, string][] = (['jejum', 'cafe', 'almoco', 'jantar', 'dormir', 'outro'] as GluMoment[]).map((m) => [m, momentLabel(m, s.afterHours)]);

  return (
    <Sheet title={item ? 'Medida' : photo ? 'Foto do aparelho' : 'Registrar'} onClose={onClose}>
      {photo && !item && (
        <>
          {!shot ? (
            <label className="cr-shot">
              <Camera size={26} />
              <b>Fotografar o visor do aparelho</b>
              <span>Abre a câmera; eu leio o número para você conferir</span>
              {camInput}
            </label>
          ) : (
            <div className="gl-photo">
              <div className="gl-th">
                <img src={shot} alt="Visor do aparelho" />
              </div>
              <div>
                {reading ? (
                  <span className="gl-read">
                    <ScanLine size={14} /> Lendo a foto…
                  </span>
                ) : (
                  read && (
                    <>
                      {read.ok && (
                        <span className="gl-read">
                          <ScanLine size={14} /> lido da foto
                        </span>
                      )}
                      <p>{read.text}</p>
                      <small>{read.ok ? 'Confira com o visor antes de salvar. Se estiver errado, é só corrigir o número.' : ''}</small>
                    </>
                  )
                )}
              </div>
            </div>
          )}
        </>
      )}
      <label className="cr-fl">Valor</label>
      <div className="gl-big">
        <input inputMode="numeric" pattern="[0-9]*" maxLength={3} placeholder="000" value={value} aria-label="Glicemia em mg/dL" onChange={(e) => setValue(e.target.value.replace(/\D/g, ''))} autoFocus={!photo && !item} />
        <em>mg/dL</em>
        {v != null && limit != null && (
          <div className={`gl-st${high ? '' : ' ok'}`}>
            {high ? (
              <>
                Acima da meta
                <br />
                {moment === 'jejum' ? 'de jejum' : `de ${s.afterHours}h após`} ({limit})
              </>
            ) : (
              'Dentro da meta'
            )}
          </div>
        )}
      </div>
      {value && v == null && <p className="cr-hint">Valor entre 20 e 600 mg/dL.</p>}
      <label className="cr-fl">Momento{!item ? ' (sugerido pela hora)' : ''}</label>
      <Chips opts={opts} value={moment} onChange={setMoment} />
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
      <label className="cr-fl">O que comeu (opcional)</label>
      <textarea className="cr-inp" rows={2} maxLength={120} value={note} placeholder="ex.: arroz, feijão, frango e salada" style={{ resize: 'none' }} onChange={(e) => setNote(e.target.value)} />
      <div className="gl-who">
        {item ? (
          <>
            Registrado por <b>{item.by ?? '—'}</b>
            {item.source === 'foto' ? ' · lido da foto' : ''}
          </>
        ) : (
          who && (
            <>
              Registrado por <b>{who === 'mamae' ? 'Mamãe' : 'Papai'}</b>
            </>
          )
        )}
      </div>
      {future && <p className="cr-hint">A hora está no futuro.</p>}
      {err && <p className="cr-err">{err}</p>}
      <button className="cr-go" disabled={busy || reading || v == null || !date || !time || future} onClick={() => void save()}>
        Salvar
      </button>
      {photo && shot && !reading && !item && (
        <label className="cr-ghost" style={{ cursor: 'pointer' }}>
          Tirar outra foto
          {camInput}
        </label>
      )}
      {item && (
        <button className="cr-ghost danger" disabled={busy} onClick={() => run(() => api<LuizaStatus>(`/api/luiza/glucose/${item.id}`, { method: 'DELETE' }), onClose)}>
          Apagar
        </button>
      )}
    </Sheet>
  );
}

/* ---------------- Metas e lembretes ---------------- */
function Switch({ on, onClick, label }: { on: boolean; onClick: () => void; label: string }) {
  return <Toggle checked={on} onChange={onClick} label={label} />;
}
function GluSettingsSheet({ s, onClose }: { s: GluSettings; onClose: () => void }) {
  const [f, setF] = useState(String(s.fasting));
  const [a1, setA1] = useState(String(s.after1h));
  const [a2, setA2] = useState(String(s.after2h));
  const [hours, setHours] = useState<1 | 2>(s.afterHours);
  const [rem, setRem] = useState(s.reminders);
  const [papai, setPapai] = useState(s.notifyPapai);
  const { busy, err, run } = useSave();
  const n = (t: string, lo: number, hiV: number) => {
    const x = Number(t.replace(/\D/g, ''));
    return t && x >= lo && x <= hiV ? x : null;
  };
  const F = n(f, 60, 200);
  const A1 = n(a1, 80, 250);
  const A2 = n(a2, 80, 250);
  const ok = F != null && A1 != null && A2 != null;
  const goal = (label: string, val: string, set: (v: string) => void) => (
    <div className="gl-tg">
      <span>{label}</span>
      <input className="cr-inp" inputMode="numeric" pattern="[0-9]*" maxLength={3} value={val} onChange={(e) => set(e.target.value.replace(/\D/g, ''))} aria-label={label} />
    </div>
  );
  const labels: Record<GluMain, string> = { jejum: 'Jejum', cafe: 'Após café', almoco: 'Após almoço', jantar: 'Após jantar' };
  return (
    <Sheet title="Metas e lembretes" onClose={onClose}>
      <label className="cr-fl">Metas (mg/dL) — use as que a obstetra passou</label>
      {goal('Jejum, abaixo de', f, setF)}
      {goal('1h após refeição, abaixo de', a1, setA1)}
      {goal('2h após refeição, abaixo de', a2, setA2)}
      <label className="cr-fl">Medir depois das refeições</label>
      <Chips<'1' | '2'> opts={[['1', '1 hora depois'], ['2', '2 horas depois']]} value={String(hours) as '1' | '2'} onChange={(v) => setHours(Number(v) as 1 | 2)} />
      <label className="cr-fl">Lembretes no app Luiza (só no celular da mamãe)</label>
      {MAIN.map((m) => (
        <div key={m} className="gl-rem">
          <span>{labels[m]}</span>
          <div className="gl-remt">
            <TimeField value={rem[m].at} onChange={(at) => at && setRem({ ...rem, [m]: { ...rem[m], at } })} />
          </div>
          <Switch on={rem[m].on} label={`Lembrete ${labels[m]}`} onClick={() => setRem({ ...rem, [m]: { ...rem[m], on: !rem[m].on } })} />
        </div>
      ))}
      <div className="gl-rem" style={{ borderBottom: 0 }}>
        <span>Avisar o Papai quando passar da meta</span>
        <Switch on={papai} label="Avisar o Papai" onClick={() => setPapai(!papai)} />
      </div>
      {!ok && <p className="cr-hint">Confira as metas (jejum entre 60 e 200; após refeição entre 80 e 250).</p>}
      {err && <p className="cr-err">{err}</p>}
      <button className="cr-go" disabled={busy || !ok} onClick={() => run(() => api<LuizaStatus>('/api/luiza/glucose-settings', { method: 'PUT', body: { fasting: F, after1h: A1, after2h: A2, afterHours: hours, reminders: rem, notifyPapai: papai } }), onClose)}>
        Salvar
      </button>
    </Sheet>
  );
}

/* ---------------- Relatório para a médica ---------------- */
export function reportText(g: GlucoseStatus, name: string, days: number, today: string) {
  const s = g.settings;
  const from = addDays(today, -(days - 1));
  const list = g.entries.filter((e) => dayOf(e.at) >= from).sort((a, b) => a.at.localeCompare(b.at));
  const target = list.filter((e) => e.limit != null);
  const high = target.filter((e) => e.high);
  const br = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
  const lines = [
    `Controle glicêmico — ${name}`,
    `${br(from)} a ${br(today)} · ${list.length} medições`,
    `Metas: jejum < ${s.fasting} · ${s.afterHours}h após refeição < ${s.afterHours === 1 ? s.after1h : s.after2h} mg/dL`,
    target.length ? `Dentro da meta: ${Math.round(((target.length - high.length) / target.length) * 100)}% (${high.length} acima)` : '',
    '',
  ];
  const byDay = new Map<string, Glucose[]>();
  for (const e of list) byDay.set(dayOf(e.at), [...(byDay.get(dayOf(e.at)) ?? []), e]);
  for (const [d, es] of byDay) lines.push(`${dayName(d)}/${d.slice(5, 7)}: ${es.map((e) => `${e.label.replace(/ após /, ' ')} ${e.value}${e.high ? '↑' : ''}${e.note ? ` (${e.note})` : ''}`).join(' · ')}`);
  lines.push('', '↑ acima da meta · valores em mg/dL');
  return lines.filter((l, i) => l || i > 3).join('\n');
}
function GluReport({ g, onClose }: { g: GlucoseStatus; onClose: () => void }) {
  const name = useLuiza((x) => x.status?.profile.name ?? 'Luiza');
  const [days, setDays] = useState<'7' | '14' | '30'>('14');
  const [msg, setMsg] = useState<string | null>(null);
  const today = todayIso();
  const n = Number(days);
  // Dias sem nenhuma medida ficam fora (o relatório é para ler rápido)
  const rows = weekRows(g.entries, today, n).filter((r) => MAIN.some((m) => r.cells[m]));
  const others = g.entries.filter((e) => dayOf(e.at) >= addDays(today, -(n - 1)) && !MAIN.includes(e.moment as GluMain));
  const text = reportText(g, `Mamãe da ${name}`, n, today);
  const share = async () => {
    setMsg(null);
    try {
      if (navigator.share) await navigator.share({ title: 'Controle glicêmico', text });
      else {
        await navigator.clipboard.writeText(text);
        setMsg('Copiado. Cole no WhatsApp ou no e-mail da médica.');
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setMsg('Não consegui compartilhar. Use Imprimir / PDF.');
    }
  };
  return (
    <Sheet title="Relatório" onClose={onClose}>
      <div className="gl-noprint">
        <Chips<'7' | '14' | '30'> opts={[['7', '7 dias'], ['14', '14 dias'], ['30', '30 dias']]} value={days} onChange={setDays} />
      </div>
      <div className="gl-report">
        <h2>Controle glicêmico</h2>
        <p>
          {text.split('\n')[1]}
          <br />
          {text.split('\n')[2]}
          {text.split('\n')[3] && (
            <>
              <br />
              {text.split('\n')[3]}
            </>
          )}
        </p>
        <table className="gl-tab">
          <thead>
            <tr>
              <th>Dia</th>
              {MAIN.map((m) => (
                <th key={m}>{SHORT[m]}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.day}>
                <td>{`${dayName(r.day)}/${r.day.slice(5, 7)}`}</td>
                {MAIN.map((m) => {
                  const e = r.cells[m];
                  return (
                    <td key={m} className={e ? (e.high ? 'hi' : '') : 'no'}>
                      {e ? `${e.value}${e.high ? '↑' : ''}` : '—'}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        {others.length > 0 && (
          <p className="gl-rnote">
            Outras: {others.map((e) => `${dayOf(e.at).slice(8, 10)}/${dayOf(e.at).slice(5, 7)} ${e.label.toLowerCase()} ${e.value}`).join(' · ')}
          </p>
        )}
        {g.entries.some((e) => e.note && dayOf(e.at) >= addDays(today, -(n - 1))) && (
          <p className="gl-rnote">
            Refeições anotadas:{' '}
            {g.entries
              .filter((e) => e.note && dayOf(e.at) >= addDays(today, -(n - 1)))
              .slice(0, 20)
              .map((e) => `${dayOf(e.at).slice(8, 10)}/${dayOf(e.at).slice(5, 7)} ${e.label.toLowerCase()} ${e.value}: ${e.note}`)
              .join(' · ')}
          </p>
        )}
        <p className="gl-rnote">↑ acima da meta · valores em mg/dL</p>
      </div>
      {msg && <p className="cr-hint gl-noprint">{msg}</p>}
      <div className="gl-btns gl-noprint">
        <button className="cr-go" onClick={() => void share()}>
          <Share2 size={17} strokeWidth={1.8} /> Enviar
        </button>
        <button className="cr-ghost" onClick={() => window.print()}>
          Imprimir / PDF
        </button>
      </div>
    </Sheet>
  );
}
