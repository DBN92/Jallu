import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Camera, Fuel, Gauge, Plus, Wrench } from 'lucide-react';
import { brl, carShort, kmText, sinceText, useCar, type CarFuel, type CarItem, type CarRecord, type CarStatus } from '../../stores/car';
import { CarGlyph } from './CarGlyph';
import { FuelCard, FuelRecordSheet, FuelSheet } from './FuelSheet';
import { CarInfoSheet, ItemSheet, KmSheet, PhotoSheet, RecordSheet, ServiceSheet } from './CarSheets';
import { FuelCompareSheet } from './FuelCompare';
import { ParkAutoSheet, ParkCard } from './Parking';
import { ObdCard } from './ObdCard';

type Open =
  | { k: 'km' }
  | { k: 'service'; preset?: string }
  | { k: 'photo' }
  | { k: 'info' }
  | { k: 'item'; item: CarItem | null }
  | { k: 'record'; rec: CarRecord }
  | { k: 'fuel' }
  | { k: 'fuelRec'; rec: CarFuel }
  | { k: 'compare' }
  | { k: 'parkAuto' }
  | null;

const MONTHS = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'];
const dm = (iso: string) => iso.slice(8, 10) + '/' + iso.slice(5, 7);

/** Partes da tela do carro. A página do tablet mostra tudo; o app do iPhone mostra uma por aba. */
export type CarSection = 'all' | 'home' | 'plan' | 'history';

export function CarView({ section = 'all', startKm = false }: { section?: CarSection; startKm?: boolean }) {
  const { status: st, error, load } = useCar();
  const [open, setOpen] = useState<Open>(startKm ? { k: 'km' } : null);
  useEffect(() => {
    void load();
  }, [load]);

  if (!st) return error ? <p className="cr-err">{error}</p> : <p className="cr-empty">Carregando…</p>;
  if (!st.car)
    return (
      <>
        <div className="cr-card">
          <p className="cr-empty">Nenhum carro cadastrado.</p>
          <button className="cr-go" onClick={() => setOpen({ k: 'info' })}>
            Cadastrar carro
          </button>
        </div>
        {open?.k === 'info' && <CarInfoSheet st={st} onClose={() => setOpen(null)} />}
      </>
    );

  const close = () => setOpen(null);
  const all = section === 'all';
  return (
    <>
      {st.review && (
        <button className="cr-review" onClick={() => setOpen({ k: 'info' })}>
          <AlertTriangle size={18} />
          <span>
            <b>Confira os dados do carro.</b> Deixei um cadastro pronto com valores padrão — toque para ajustar o km, o ano e o seguro.
          </span>
        </button>
      )}
      {all ? (
        <div className="cr-grid">
          <div style={{ minWidth: 0, display: 'grid', gap: 14 }}>
            <CarCard st={st} setOpen={setOpen} />
            <ObdCard st={st} />
            <ParkCard st={st} onAuto={() => setOpen({ k: 'parkAuto' })} />
            <FuelCard st={st} onAdd={() => setOpen({ k: 'fuel' })} onOpen={(rec) => setOpen({ k: 'fuelRec', rec })} onCompare={() => setOpen({ k: 'compare' })} />
          </div>
          <div style={{ minWidth: 0 }}>
            <Metrics st={st} setOpen={setOpen} />
            <div className="cr-two">
              <Plan st={st} setOpen={setOpen} />
              <History st={st} setOpen={setOpen} />
            </div>
          </div>
        </div>
      ) : section === 'home' ? (
        <div className="cr-grid">
          <CarCard st={st} setOpen={setOpen} />
          <ObdCard st={st} />
          <ParkCard st={st} onAuto={() => setOpen({ k: 'parkAuto' })} />
          <Metrics st={st} setOpen={setOpen} />
          <FuelCard st={st} onAdd={() => setOpen({ k: 'fuel' })} onOpen={(rec) => setOpen({ k: 'fuelRec', rec })} onCompare={() => setOpen({ k: 'compare' })} limit={2} />
          <Plan st={st} setOpen={setOpen} limit={3} />
        </div>
      ) : section === 'plan' ? (
        <Plan st={st} setOpen={setOpen} />
      ) : (
        <History st={st} setOpen={setOpen} />
      )}
      {open?.k === 'km' && <KmSheet st={st} onClose={close} />}
      {open?.k === 'service' && <ServiceSheet st={st} preset={open.preset} onClose={close} />}
      {open?.k === 'photo' && <PhotoSheet st={st} onClose={close} onService={() => setOpen({ k: 'service' })} />}
      {open?.k === 'info' && <CarInfoSheet st={st} onClose={close} />}
      {open?.k === 'item' && <ItemSheet item={open.item} onClose={close} />}
      {open?.k === 'record' && <RecordSheet rec={open.rec} onClose={close} />}
      {open?.k === 'fuel' && <FuelSheet st={st} onClose={close} />}
      {open?.k === 'fuelRec' && <FuelRecordSheet rec={open.rec} onClose={close} />}
      {open?.k === 'compare' && st.fuel && <FuelCompareSheet st={st} onClose={close} />}
      {open?.k === 'parkAuto' && <ParkAutoSheet st={st} onClose={close} />}
    </>
  );
}

type P = { st: CarStatus; setOpen: (o: Open) => void };

function CarCard({ st, setOpen }: P) {
  const c = st.car!;
  const sub = [c.year, c.color].filter(Boolean).join(' · ');
  return (
    <div className="cr-card">
      <div className="cr-label">
        Meu carro
        <button onClick={() => setOpen({ k: 'info' })}>Editar</button>
      </div>
      <div className="cr-stage">
        <img className="cr-car" src="/carro/carro.webp" alt="" />
        <img className="cr-car cr-refl" src="/carro/carro.webp" alt="" aria-hidden="true" />
      </div>
      <div className="cr-name">
        <b>{c.nickname || c.model}</b>
        <span>{c.nickname ? c.model : sub}</span>
      </div>
      <div className="cr-actions">
        <button className="cr-btn" onClick={() => setOpen({ k: 'km' })}>
          <Gauge size={16} />
          Atualizar km
        </button>
        <button className="cr-btn" onClick={() => setOpen({ k: 'fuel' })}>
          <Fuel size={16} />
          Abastecer
        </button>
        <button className="cr-btn" onClick={() => setOpen({ k: 'service' })}>
          <Wrench size={16} />
          Registrar serviço
        </button>
        <button className="cr-btn" onClick={() => setOpen({ k: 'photo' })}>
          <Camera size={16} />
          Foto da nota
        </button>

      </div>
    </div>
  );
}

function Metrics({ st, setOpen }: P) {
  const oil = st.items.find((i) => i.icon === 'droplet');
  const ins = st.items.find((i) => i.icon === 'shield');
  const lvl = (i?: CarItem) => (i?.level === 'late' ? ' late' : i?.level === 'warn' ? ' warn' : '');
  return (
    <div className="cr-mets">
      <button className="cr-met" onClick={() => setOpen({ k: 'km' })}>
        <small>Quilometragem</small>
        <b>
          {st.car!.km.toLocaleString('pt-BR')}
          <em>km</em>
        </b>
        <span>{sinceText(st.car!.kmAt)}</span>
      </button>
      <button className="cr-met" onClick={() => oil && setOpen({ k: 'item', item: oil })}>
        <small>Troca de óleo</small>
        <b>{oil && oil.level !== 'unknown' ? oil.due : '—'}</b>
        <span className={`cr-bar${lvl(oil)}`}>
          <i style={{ width: `${Math.round((oil?.pct ?? 0) * 100)}%` }} />
        </span>
      </button>
      <button className="cr-met" onClick={() => ins && setOpen({ k: 'item', item: ins })}>
        <small>Seguro</small>
        <b>{ins?.nextDate ? dm(ins.nextDate) : '—'}</b>
        <span>{ins?.nextDate ? ins.due : 'informe o vencimento'}</span>
      </button>
      <div className="cr-met">
        <small>Gasto no ano</small>
        <b>{brl(st.stats.yearCost)}</b>
        <span>{st.stats.perKm !== null ? `${brl(Math.round(st.stats.perKm * 100) / 100)}/km` : 'sem gastos'}</span>
      </div>
    </div>
  );
}

function Plan({ st, setOpen, limit }: P & { limit?: number }) {
  const items = limit ? st.items.slice(0, limit) : st.items;
  return (
    <div className="cr-card">
      <div className="cr-label">
        Próximas manutenções
        <button onClick={() => setOpen({ k: 'item', item: null })}>
          <Plus size={13} style={{ display: 'inline', verticalAlign: '-2px' }} /> Item
        </button>
      </div>
      {items.length === 0 && <p className="cr-empty">Nenhum item no plano.</p>}
      {items.map((i) => (
        <button key={i.id} className="cr-row" onClick={() => setOpen({ k: 'item', item: i })}>
          <span className={`cr-ic ${i.level}`}>
            <CarGlyph icon={i.icon} />
          </span>
          <span style={{ minWidth: 0 }}>
            <p>{i.name}</p>
            <small>{detail(i)}</small>
            {i.level !== 'unknown' && (
              <span className={`cr-bar ${i.level}`}>
                <i style={{ width: `${Math.round(i.pct * 100)}%` }} />
              </span>
            )}
          </span>
          <b className={i.level}>{i.level === 'unknown' ? 'informar' : i.due}</b>
        </button>
      ))}
    </div>
  );
}

/** “a cada 10.000 km ou 12 meses · última: 02/03” */
function detail(i: CarItem) {
  if (i.mode === 'date') return i.nextDate ? `vence ${i.nextDate.split('-').reverse().join('/')}` : 'informe a data de vencimento';
  const every = [i.everyKm ? kmText(i.everyKm) : null, i.mode === 'both' && i.everyMonths ? `${i.everyMonths} meses` : null].filter(Boolean).join(' ou ');
  if (i.lastKm === null && !i.lastDate) return `a cada ${every} · quando foi a última?`;
  return `a cada ${every}${i.lastDate ? ` · última ${dm(i.lastDate)}` : ''}`;
}

function History({ st, setOpen }: P) {
  const kinds = useMemo(() => st.stats.byKind.slice(0, 2).map((k) => k.name), [st]);
  const [tab, setTab] = useState<string | null>(null);
  const list = (tab ? st.services.filter((s) => s.names.includes(tab)) : st.services).slice(0, 8);
  const max = Math.max(1, ...st.stats.byMonth);
  const month = new Date().getMonth();
  return (
    <div className="cr-card">
      <div className="cr-label">
        Histórico
        <button onClick={() => setOpen({ k: 'service' })}>
          <Plus size={13} style={{ display: 'inline', verticalAlign: '-2px' }} /> Serviço
        </button>
      </div>
      {kinds.length > 1 && (
        <div className="cr-tabs">
          <button className={tab === null ? 'on' : ''} onClick={() => setTab(null)}>
            Tudo
          </button>
          {kinds.map((k) => (
            <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
              {carShort(k)}
            </button>
          ))}
        </div>
      )}
      {list.length === 0 && <p className="cr-empty">Nada registrado ainda. Conte para a Luna (“troquei o óleo hoje com 12 mil km”) ou toque em Serviço.</p>}
      {list.map((s) => (
        <button key={s.id} className="cr-hist" onClick={() => setOpen({ k: 'record', rec: s })}>
          <span>{dm(s.date)}</span>
          <span style={{ minWidth: 0 }}>
            <span className="cr-one">{s.names.join(', ')}</span>
            <small>{[s.km !== null ? kmText(s.km) : null, s.place, s.photo ? '📎 nota' : null].filter(Boolean).join(' · ')}</small>
          </span>
          <b>{s.cost !== null ? brl(s.cost) : ''}</b>
        </button>
      ))}
      <div className="cr-label" style={{ marginTop: 14 }}>
        Gasto por mês <i>{st.stats.year}</i>
      </div>
      <div className="cr-months">
        {st.stats.byMonth.map((v, m) => (
          <i key={m} className={v > 0 ? 'on' : ''} style={{ height: `${Math.max(6, (v / max) * 100)}%`, opacity: m > month ? 0.4 : 1 }} title={brl(v)} />
        ))}
      </div>
      <div className="cr-ml">
        {MONTHS.map((m, i) => (
          <span key={i}>{m}</span>
        ))}
      </div>
    </div>
  );
}
