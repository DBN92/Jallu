import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CalendarDays, Camera, X } from 'lucide-react';
import { api, errorMessage } from '../../services/api';
import { brl, kmText, useCar, type CarIcon, type CarItem, type CarRecord, type CarStatus } from '../../stores/car';
import { CarGlyph } from './CarGlyph';

export const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
/** "12.500" / "12500 km" → 12500 */
export const num = (s: string) => {
  const n = Number(s.replace(/[^\d]/g, ''));
  return s.trim() && Number.isFinite(n) ? n : null;
};
/** "150,90" → 150.9 */
export const money = (s: string) => {
  const t = s.replace(/[^\d,.]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
  const n = Number(t);
  return t && Number.isFinite(n) ? n : null;
};
/** Foto do celular → JPEG de até 1600 px (cabe no limite de 4 MB e fica legível) */
export async function toJpeg(file: File): Promise<Blob> {
  const img = await createImageBitmap(file);
  const k = Math.min(1, 1600 / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * k);
  c.height = Math.round(img.height * k);
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  return new Promise((ok, bad) => c.toBlob((b) => (b ? ok(b) : bad(new Error('Não consegui ler a foto.'))), 'image/jpeg', 0.82));
}
async function photoForm(file: File) {
  const f = new FormData();
  f.append('photo', await toJpeg(file), 'nota.jpg');
  return f;
}
export const thousands = (n: number | null | undefined) => (n || n === 0 ? n.toLocaleString('pt-BR') : '');

/**
 * Data mostrada como 03/12/2026. O campo de data do iPhone fica invisível por cima (abre o seletor
 * do próprio iPhone ao tocar), porque o desenho dele não respeita a largura da coluna.
 */
export function DateField({ value, onChange, max }: { value: string; onChange: (v: string) => void; max?: string }) {
  return (
    <label className="cr-inp cr-date">
      <span className={value ? '' : 'cr-ph'}>{value ? value.split('-').reverse().join('/') : 'escolher'}</span>
      <CalendarDays size={17} />
      <input type="date" value={value} max={max} onChange={(e) => onChange(e.target.value)} aria-label="Data" />
    </label>
  );
}

/** Escolher foto (câmera ou galeria do celular), com o texto em português */
function PhotoPick({ file, onPick }: { file: File | null; onPick: (f: File | null) => void }) {
  return (
    <label className="cr-inp" style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', color: file ? '#e0f2fe' : 'rgba(148,163,184,0.8)' }}>
      <Camera size={18} style={{ flex: 'none', color: '#a5f3fc' }} />
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{file ? file.name : 'Tirar ou escolher foto'}</span>
      <input type="file" accept="image/*" style={{ display: 'none' }} onChange={(e) => onPick(e.target.files?.[0] ?? null)} />
    </label>
  );
}

export function Sheet({ title, onClose, children, module = 'Carro' }: { title: string; onClose: () => void; children: ReactNode; module?: string }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  // Direto no <body>: no iPhone, dentro da área que rola, a janela ficava por baixo da barra de baixo
  // (e o botão Salvar sumia atrás dela)
  return createPortal(
    <div className="cr-shade" onClick={onClose}>
      <div className="cr-sheet" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="cr-sh">
          <div className="cr-label">{module} · {title}</div>
          <button className="cr-x" onClick={onClose} aria-label="Fechar">
            <X size={16} />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

/** Salva e devolve a situação nova para a tela (o servidor responde sempre com o status completo) */
export function useSave() {
  const set = useCar((s) => s.set);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = async (fn: () => Promise<CarStatus>, done: () => void) => {
    setBusy(true);
    setErr(null);
    try {
      set(await fn());
      done();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, err, run };
}

/* ---------------- Atualizar km ---------------- */
export function KmSheet({ st, onClose }: { st: CarStatus; onClose: () => void }) {
  const [v, setV] = useState('');
  const { busy, err, run } = useSave();
  const km = num(v);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const next = st.items.find((i) => i.nextKm !== null && i.level !== 'unknown');
  return (
    <Sheet title="Atualizar km" onClose={onClose}>
      <div className="cr-bigk">
        {(km ?? st.car?.km ?? 0).toLocaleString('pt-BR')}
        <small>km</small>
      </div>
      <p className="cr-note" style={{ textAlign: 'center', marginTop: 0 }}>
        Antes: {kmText(st.car?.km ?? 0)} · média de {kmText(st.kmPerMonth)} por mês
      </p>
      <label className="cr-fl">Quanto marca o painel agora?</label>
      <input ref={ref} className="cr-inp" inputMode="numeric" placeholder="ex.: 12.500" value={v} onChange={(e) => setV(thousands(num(e.target.value)))} />
      {next && km !== null && next.nextKm !== null && (
        <p className="cr-note">
          {next.name}: {next.nextKm - km > 0 ? <>faltam <b>{kmText(next.nextKm - km)}</b></> : <b>já passou do km</b>}
        </p>
      )}
      {err && <p className="cr-err">{err}</p>}
      <button className="cr-go" disabled={busy || km === null} onClick={() => run(() => api<CarStatus>('/api/car/km', { body: { km } }), onClose)}>
        Salvar km
      </button>
    </Sheet>
  );
}

/* ---------------- Registrar serviço ---------------- */
export function ServiceSheet({ st, preset, onClose }: { st: CarStatus; preset?: string; onClose: () => void }) {
  const [sel, setSel] = useState<string[]>(preset ? [preset] : []);
  const [other, setOther] = useState<string | null>(null);
  const [date, setDate] = useState(todayIso());
  const [km, setKm] = useState(thousands(st.car?.km));
  const [cost, setCost] = useState('');
  const [place, setPlace] = useState('');
  const [note, setNote] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  const { busy, err, run } = useSave();
  const toggle = (id: string) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const ok = sel.length > 0 || !!other?.trim();
  const save = () =>
    run(async () => {
      let r = await api<CarStatus & { created?: string }>('/api/car/services', {
        body: { date, km: num(km), itemIds: sel, extra: other?.trim() || null, cost: money(cost), place, note },
      });
      if (photo && r.created) {
        r = await api<CarStatus>(`/api/car/services/${r.created}/photo`, { form: await photoForm(photo) });
      }
      return r;
    }, onClose);
  return (
    <Sheet title="Registrar serviço" onClose={onClose}>
      <label className="cr-fl">O que foi feito</label>
      <div className="cr-chips">
        {st.items.map((i) => (
          <button key={i.id} className={`cr-chip${sel.includes(i.id) ? ' on' : ''}`} onClick={() => toggle(i.id)}>
            <CarGlyph icon={i.icon} size={14} />
            {i.name}
          </button>
        ))}
        <button className={`cr-chip${other !== null ? ' on' : ''}`} onClick={() => setOther((o) => (o === null ? '' : null))}>
          + Outro
        </button>
      </div>
      {other !== null && <input className="cr-inp" style={{ marginTop: 8 }} placeholder="ex.: troca de lâmpada" value={other} onChange={(e) => setOther(e.target.value)} maxLength={60} />}
      <div className="cr-g2">
        <div>
          <label className="cr-fl">Data</label>
          <DateField value={date} max={todayIso()} onChange={setDate} />
        </div>
        <div>
          <label className="cr-fl">Km no dia</label>
          <input className="cr-inp" inputMode="numeric" value={km} onChange={(e) => setKm(thousands(num(e.target.value)))} />
        </div>
        <div>
          <label className="cr-fl">Valor (R$)</label>
          <input className="cr-inp" inputMode="decimal" placeholder="0,00" value={cost} onChange={(e) => setCost(e.target.value)} />
        </div>
        <div>
          <label className="cr-fl">Onde</label>
          <input className="cr-inp" placeholder="oficina, posto…" value={place} onChange={(e) => setPlace(e.target.value)} maxLength={60} />
        </div>
      </div>
      <label className="cr-fl">Observação</label>
      <input className="cr-inp" placeholder="ex.: óleo 0W-20 sintético" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />
      <label className="cr-fl">Foto da nota (opcional)</label>
      <PhotoPick file={photo} onPick={setPhoto} />
      {err && <p className="cr-err">{err}</p>}
      <button className="cr-go" disabled={busy || !ok} onClick={save}>
        {busy ? 'Salvando…' : 'Salvar serviço'}
      </button>
      {!ok && <p className="cr-hint">Marque o que foi feito para salvar.</p>}
      <p className="cr-note">Os itens marcados recomeçam a contar a partir desta data e deste km.</p>
    </Sheet>
  );
}

/* ---------------- Foto da nota (adicionar a um serviço já feito) ---------------- */
export function PhotoSheet({ st, onClose, onService }: { st: CarStatus; onClose: () => void; onService: () => void }) {
  const [sid, setSid] = useState(st.services[0]?.id ?? '');
  const [file, setFile] = useState<File | null>(null);
  const { busy, err, run } = useSave();
  if (!st.services.length)
    return (
      <Sheet title="Foto da nota" onClose={onClose}>
        <p className="cr-note" style={{ marginTop: 0 }}>Nenhum serviço registrado ainda. Registre o serviço e anexe a foto da nota nele.</p>
        <button className="cr-go" onClick={onService}>
          Registrar serviço
        </button>
      </Sheet>
    );
  return (
    <Sheet title="Foto da nota" onClose={onClose}>
      <label className="cr-fl">De qual serviço?</label>
      <select className="cr-inp" value={sid} onChange={(e) => setSid(e.target.value)}>
        {st.services.slice(0, 30).map((s) => (
          <option key={s.id} value={s.id}>
            {s.date.split('-').reverse().join('/')} · {s.names.join(', ')}
          </option>
        ))}
      </select>
      <label className="cr-fl">Foto</label>
      <PhotoPick file={file} onPick={setFile} />
      {err && <p className="cr-err">{err}</p>}
      <button
        className="cr-go"
        disabled={busy || !file || !sid}
        onClick={() =>
          run(async () => api<CarStatus>(`/api/car/services/${sid}/photo`, { form: await photoForm(file!) }), onClose)
        }
      >
        Enviar foto
      </button>
      <p className="cr-note">A foto fica só no servidor da casa.</p>
    </Sheet>
  );
}

/* ---------------- Ver um serviço do histórico ---------------- */
export function RecordSheet({ rec, onClose }: { rec: CarRecord; onClose: () => void }) {
  const { busy, err, run } = useSave();
  const [confirm, setConfirm] = useState(false);
  return (
    <Sheet title={rec.date.split('-').reverse().join('/')} onClose={onClose}>
      <div className="cr-line">
        <span>Serviço</span>
        <b>{rec.names.join(', ')}</b>
      </div>
      {rec.km !== null && (
        <div className="cr-line">
          <span>Km</span>
          <b>{kmText(rec.km)}</b>
        </div>
      )}
      {rec.cost !== null && (
        <div className="cr-line">
          <span>Valor</span>
          <b>{brl(rec.cost)}</b>
        </div>
      )}
      {rec.place && (
        <div className="cr-line">
          <span>Onde</span>
          <b>{rec.place}</b>
        </div>
      )}
      {rec.note && <p className="cr-note">{rec.note}</p>}
      {rec.photo && <img className="cr-photo" src={`/api/car/services/${rec.id}/photo`} alt="Nota do serviço" />}
      {err && <p className="cr-err">{err}</p>}
      <button className="cr-ghost danger" disabled={busy} onClick={() => (confirm ? run(() => api<CarStatus>(`/api/car/services/${rec.id}`, { method: 'DELETE' }), onClose) : setConfirm(true))}>
        {confirm ? 'Toque de novo para apagar' : 'Apagar registro'}
      </button>
    </Sheet>
  );
}

/* ---------------- Cadastro do carro ---------------- */
export function CarInfoSheet({ st, onClose }: { st: CarStatus; onClose: () => void }) {
  const c = st.car;
  const ins = st.items.find((i) => i.icon === 'shield' && i.mode === 'date');
  const [f, setF] = useState({
    model: c?.model ?? '',
    year: c?.year ? String(c.year) : '',
    nickname: c?.nickname ?? '',
    color: c?.color ?? '',
    plateEnd: c?.plateEnd ?? '',
    uf: c?.uf ?? '',
    insurer: c?.insurer ?? '',
    insuranceDue: ins?.dueDate ?? '',
    tankL: c?.tankL ? String(c.tankL) : '',
    km: thousands(c?.km ?? 0),
  });
  const { busy, err, run } = useSave();
  const up = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((s) => ({ ...s, [k]: e.target.value }));
  return (
    <Sheet title="Cadastro" onClose={onClose}>
      <label className="cr-fl">Modelo</label>
      <input className="cr-inp" value={f.model} onChange={up('model')} maxLength={60} />
      <div className="cr-g2">
        <div>
          <label className="cr-fl">Ano</label>
          <input className="cr-inp" inputMode="numeric" placeholder="ex.: 2022" value={f.year} onChange={up('year')} maxLength={4} />
        </div>
        <div>
          <label className="cr-fl">Apelido</label>
          <input className="cr-inp" placeholder="opcional" value={f.nickname} onChange={up('nickname')} maxLength={40} />
        </div>
        <div>
          <label className="cr-fl">Cor</label>
          <input className="cr-inp" value={f.color} onChange={up('color')} maxLength={40} />
        </div>
        <div>
          <label className="cr-fl">Km atual</label>
          <input className="cr-inp" inputMode="numeric" value={f.km} onChange={(e) => setF((s) => ({ ...s, km: thousands(num(e.target.value)) }))} />
        </div>
        <div>
          <label className="cr-fl">Final da placa</label>
          <input className="cr-inp" inputMode="numeric" placeholder="só o último número" value={f.plateEnd} onChange={up('plateEnd')} maxLength={1} />
        </div>
        <div>
          <label className="cr-fl">Estado (UF)</label>
          <input className="cr-inp" placeholder="ex.: SP" value={f.uf} onChange={up('uf')} maxLength={2} style={{ textTransform: 'uppercase' }} />
        </div>
        <div>
          <label className="cr-fl">Seguradora</label>
          <input className="cr-inp" placeholder="opcional" value={f.insurer} onChange={up('insurer')} maxLength={40} />
        </div>
        <div>
          <label className="cr-fl">Seguro vence</label>
          <DateField value={f.insuranceDue} onChange={(v) => setF((x) => ({ ...x, insuranceDue: v }))} />
        </div>
        <div>
          <label className="cr-fl">Tanque (litros)</label>
          <input className="cr-inp" inputMode="numeric" placeholder="ex.: 55" value={f.tankL} onChange={up('tankL')} maxLength={3} />
        </div>
      </div>
      <p className="cr-note">O final da placa e o estado servem para lembrar do IPVA e do licenciamento. A placa inteira não é guardada. O tanque serve para a ponte do carro calcular litros e consumo (está no manual).</p>
      {err && <p className="cr-err">{err}</p>}
      <button
        className="cr-go"
        disabled={busy || !f.model.trim()}
        onClick={() =>
          run(
            () =>
              api<CarStatus>('/api/car', {
                method: 'PUT',
                body: {
                  model: f.model,
                  year: num(f.year),
                  nickname: f.nickname,
                  color: f.color,
                  plateEnd: f.plateEnd,
                  uf: f.uf,
                  insurer: f.insurer,
                  insuranceDue: f.insuranceDue || null,
                  tankL: ((t) => (t != null && t >= 10 && t <= 150 ? t : null))(num(f.tankL)),
                  km: num(f.km) ?? 0,
                },
              }),
            onClose,
          )
        }
      >
        Salvar
      </button>
    </Sheet>
  );
}

/* ---------------- Item do plano (novo ou editar) ---------------- */
const ICONS: { v: CarIcon; label: string }[] = [
  { v: 'droplet', label: 'Óleo' },
  { v: 'filter', label: 'Filtro' },
  { v: 'disc', label: 'Pneus' },
  { v: 'brake', label: 'Freios' },
  { v: 'wrench', label: 'Revisão' },
  { v: 'battery', label: 'Bateria' },
  { v: 'belt', label: 'Correia' },
  { v: 'wind', label: 'Ar' },
  { v: 'shield', label: 'Seguro' },
  { v: 'file', label: 'Documento' },
  { v: 'car', label: 'Outro' },
];

export function ItemSheet({ item, onClose }: { item: CarItem | null; onClose: () => void }) {
  const [f, setF] = useState({
    name: item?.name ?? '',
    icon: item?.icon ?? ('wrench' as CarIcon),
    mode: item?.mode ?? ('both' as CarItem['mode']),
    everyKm: thousands(item?.everyKm),
    everyMonths: item?.everyMonths ? String(item.everyMonths) : '',
    lastKm: thousands(item?.lastKm),
    lastDate: item?.lastDate ?? '',
    dueDate: item?.dueDate ?? '',
    warnKm: thousands(item?.warnKm ?? 1000),
    warnDays: String(item?.warnDays ?? 15),
    push: item?.push ?? true,
    home: item?.home ?? true,
    note: item?.note ?? '',
  });
  const { busy, err, run } = useSave();
  const [confirm, setConfirm] = useState(false);
  const up = (k: keyof typeof f, n = false) => (e: { target: { value: string } }) => setF((s) => ({ ...s, [k]: n ? thousands(num(e.target.value)) : e.target.value }));
  const date = f.mode === 'date';
  const body = () => ({
    ...(item ? { id: item.id } : {}),
    name: f.name,
    icon: f.icon,
    mode: f.mode,
    everyKm: date || f.mode === 'both' || f.mode === 'km' ? (date ? null : num(f.everyKm)) : null,
    everyMonths: f.mode === 'km' ? null : num(f.everyMonths),
    lastKm: date ? null : num(f.lastKm),
    lastDate: f.lastDate || null,
    dueDate: date ? f.dueDate || null : null,
    warnKm: num(f.warnKm) ?? 0,
    warnDays: num(f.warnDays) ?? 0,
    push: f.push,
    home: f.home,
    note: f.note,
  });
  return (
    <Sheet title={item ? 'Editar item' : 'Novo item'} onClose={onClose}>
      <label className="cr-fl">Nome</label>
      <input className="cr-inp" placeholder="ex.: Troca do filtro de ar" value={f.name} onChange={up('name')} maxLength={50} />
      <label className="cr-fl">Ícone</label>
      <div className="cr-chips">
        {ICONS.map((i) => (
          <button key={i.v} className={`cr-chip${f.icon === i.v ? ' on' : ''}`} onClick={() => setF((s) => ({ ...s, icon: i.v }))} aria-label={i.label} title={i.label}>
            <CarGlyph icon={i.v} size={15} />
          </button>
        ))}
      </div>
      <label className="cr-fl">Como conta</label>
      <div className="cr-seg">
        {(
          [
            ['both', 'Km e tempo'],
            ['km', 'Só km'],
            ['date', 'Data fixa'],
          ] as const
        ).map(([m, l]) => (
          <button key={m} className={f.mode === m ? 'on' : ''} onClick={() => setF((s) => ({ ...s, mode: m }))}>
            {l}
          </button>
        ))}
      </div>
      {date ? (
        <div className="cr-g2">
          <div>
            <label className="cr-fl">Vence em</label>
            <DateField value={f.dueDate} onChange={(v) => setF((x) => ({ ...x, dueDate: v }))} />
          </div>
          <div>
            <label className="cr-fl">Repete a cada (meses)</label>
            <input className="cr-inp" inputMode="numeric" placeholder="ex.: 12" value={f.everyMonths} onChange={up('everyMonths')} />
          </div>
        </div>
      ) : (
        <>
          <div className="cr-g2">
            <div>
              <label className="cr-fl">A cada (km)</label>
              <input className="cr-inp" inputMode="numeric" placeholder="ex.: 10.000" value={f.everyKm} onChange={up('everyKm', true)} />
            </div>
            {f.mode === 'both' && (
              <div>
                <label className="cr-fl">ou a cada (meses)</label>
                <input className="cr-inp" inputMode="numeric" placeholder="ex.: 12" value={f.everyMonths} onChange={up('everyMonths')} />
              </div>
            )}
            <div>
              <label className="cr-fl">Última vez (km)</label>
              <input className="cr-inp" inputMode="numeric" placeholder="não sei" value={f.lastKm} onChange={up('lastKm', true)} />
            </div>
            <div>
              <label className="cr-fl">Última vez (data)</label>
              <DateField value={f.lastDate} onChange={(v) => setF((x) => ({ ...x, lastDate: v }))} />
            </div>
          </div>
        </>
      )}
      <div className="cr-g2">
        {!date && (
          <div>
            <label className="cr-fl">Avisar antes (km)</label>
            <input className="cr-inp" inputMode="numeric" value={f.warnKm} onChange={up('warnKm', true)} />
          </div>
        )}
        <div>
          <label className="cr-fl">Avisar antes (dias)</label>
          <input className="cr-inp" inputMode="numeric" value={f.warnDays} onChange={up('warnDays')} />
        </div>
      </div>
      <div style={{ marginTop: 10 }}>
        <label className="cr-line" style={{ cursor: 'pointer' }}>
          <span>Avisar no celular</span>
          <input type="checkbox" checked={f.push} onChange={(e) => setF((s) => ({ ...s, push: e.target.checked }))} />
        </label>
        <label className="cr-line" style={{ cursor: 'pointer', borderBottom: 0 }}>
          <span>Mostrar na tela inicial</span>
          <input type="checkbox" checked={f.home} onChange={(e) => setF((s) => ({ ...s, home: e.target.checked }))} />
        </label>
      </div>
      {err && <p className="cr-err">{err}</p>}
      <button className="cr-go" disabled={busy || !f.name.trim()} onClick={() => run(() => api<CarStatus>('/api/car/items', { method: 'PUT', body: body() }), onClose)}>
        Salvar
      </button>
      {item && (
        <button className="cr-ghost danger" disabled={busy} onClick={() => (confirm ? run(() => api<CarStatus>(`/api/car/items/${item.id}`, { method: 'DELETE' }), onClose) : setConfirm(true))}>
          {confirm ? 'Toque de novo para excluir' : 'Excluir item'}
        </button>
      )}
    </Sheet>
  );
}
