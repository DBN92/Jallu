import { useEffect, useMemo, useState } from 'react';
import { Camera, Fuel, Plus, ScanLine } from 'lucide-react';
import { api, errorMessage } from '../../services/api';
import { brl, dec1, FUELS, fuelName, kmText, type CarFuel, type CarStatus, type FuelKind } from '../../stores/car';
import { DateField, Sheet, money, num, thousands, toJpeg, todayIso, useSave } from './CarSheets';

/** O que o servidor leu na foto do visor da bomba */
interface FuelRead {
  liters: number | null;
  total: number | null;
  price: number | null;
  fuel: FuelKind | null;
}
const dm = (iso: string) => iso.slice(8, 10) + '/' + iso.slice(5, 7);
/** 40.215 → "40,215" (campo de texto) */
const br = (n: number | null | undefined, d = 2) => (n === null || n === undefined ? '' : n.toLocaleString('pt-BR', { maximumFractionDigits: d, useGrouping: false }));

/* ---------------- Abastecer ---------------- */
export function FuelSheet({ st, onClose }: { st: CarStatus; onClose: () => void }) {
  const last = st.fuel?.fills[0];
  const [file, setFile] = useState<File | null>(null);
  const [shot, setShot] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [read, setRead] = useState<string | null>(null);
  const [liters, setLiters] = useState('');
  const [total, setTotal] = useState('');
  const [price, setPrice] = useState('');
  const [fuel, setFuel] = useState<FuelKind>(last?.fuel ?? 'gasolina');
  const [km, setKm] = useState('');
  const [full, setFull] = useState(true);
  // A ideia é só tirar os números da foto; guardar a imagem é opcional
  const [keep, setKeep] = useState(false);
  const [place, setPlace] = useState(last?.place ?? '');
  const [date, setDate] = useState(todayIso());
  const { busy, err, run } = useSave();
  useEffect(() => () => void (shot && URL.revokeObjectURL(shot)), [shot]);

  const L = money(liters);
  const T = money(total);
  const P = money(price);
  // Com dois dos três, o terceiro sai da conta (o visor mostra os três, mas às vezes um sai cortado)
  const calc = useMemo(() => {
    if (L && T && !P) return { price: T / L };
    if (L && P && !T) return { total: L * P };
    if (T && P && !L) return { liters: T / P };
    return {};
  }, [L, T, P]);
  const fL = L ?? calc.liters ?? null;
  const fT = T ?? calc.total ?? null;
  const fP = P ?? calc.price ?? null;
  const K = num(km);
  const prevKm = st.fuel?.fills.find((f) => f.km !== null)?.km ?? null;
  const kmBad = K !== null && prevKm !== null && K < prevKm;
  const ok = !!fL && !!fT && fL > 0 && fT > 0 && !kmBad;

  const pick = async (f: File | null) => {
    if (!f) return;
    setFile(f);
    setShot(URL.createObjectURL(f));
    setReading(true);
    setRead(null);
    try {
      const form = new FormData();
      form.append('photo', await toJpeg(f), 'bomba.jpg');
      const r = await api<FuelRead>('/api/car/fuel/read', { form });
      if (r.liters) setLiters(br(r.liters, 3));
      if (r.total) setTotal(r.total.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false }));
      if (r.price) setPrice(br(r.price, 3));
      if (r.fuel) setFuel(r.fuel);
      setRead(r.liters || r.total ? 'Li estes números na foto — confira antes de salvar.' : 'Não consegui ler os números. Digite abaixo.');
    } catch (e) {
      setRead(`Não consegui ler a foto (${errorMessage(e)}). Digite abaixo.`);
    } finally {
      setReading(false);
    }
  };

  const save = () =>
    run(async () => {
      const body = { date, km: K, liters: fL, total: fT, fuel, full, place: place.trim() || null };
      let s = await api<CarStatus & { created?: string }>('/api/car/fuel', { body });
      if (file && keep && s.created) {
        const form = new FormData();
        form.append('photo', await toJpeg(file), 'bomba.jpg');
        s = await api<CarStatus>(`/api/car/fuel/${s.created}/photo`, { form });
      }
      return s;
    }, onClose);

  return (
    <Sheet title="Abastecer" onClose={onClose}>
      {!shot ? (
        <label className="cr-shot">
          <Camera size={26} />
          <b>Fotografar o visor da bomba</b>
          <span>Abre a câmera; eu leio os litros, o total e o preço por litro</span>
          <input type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={(e) => void pick(e.target.files?.[0] ?? null)} />
        </label>
      ) : (
        <div className="cr-thumb">
          <img src={shot} alt="Visor da bomba" />
          {reading ? (
            <span className="cr-reading">
              <ScanLine size={16} /> Lendo a foto…
            </span>
          ) : (
            <label className="cr-retake">
              Tirar outra
              <input type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={(e) => void pick(e.target.files?.[0] ?? null)} />
            </label>
          )}
        </div>
      )}
      {read && <p className={read.startsWith('Li ') ? 'cr-readok' : 'cr-hint'}>{read}</p>}
      {shot && !reading && (
        <button className={`cr-full${keep ? ' on' : ''}`} onClick={() => setKeep(!keep)} aria-pressed={keep}>
          <span className="cr-box">{keep ? '✓' : ''}</span>
          <span>
            <b>Guardar a foto</b>
            <small>{keep ? 'A foto fica salva com o abastecimento, no servidor da casa' : 'Desmarcado: só os números são salvos e a foto é descartada'}</small>
          </span>
        </button>
      )}

      <div className="cr-g2" style={{ marginTop: 4 }}>
        <div>
          <label className="cr-fl">Litros</label>
          <input className="cr-inp" inputMode="decimal" placeholder={calc.liters ? br(calc.liters, 3) : '0,000'} value={liters} onChange={(e) => setLiters(e.target.value)} />
        </div>
        <div>
          <label className="cr-fl">Total (R$)</label>
          <input className="cr-inp" inputMode="decimal" placeholder={calc.total ? br(calc.total) : '0,00'} value={total} onChange={(e) => setTotal(e.target.value)} />
        </div>
        <div>
          <label className="cr-fl">Preço por litro</label>
          <input className="cr-inp" inputMode="decimal" placeholder={calc.price ? br(calc.price, 3) : '0,000'} value={price} onChange={(e) => setPrice(e.target.value)} />
        </div>
        <div>
          <label className="cr-fl">Km no painel</label>
          <input className="cr-inp" inputMode="numeric" placeholder={thousands(st.car?.km)} value={km} onChange={(e) => setKm(thousands(num(e.target.value)))} />
        </div>
      </div>
      {kmBad && <p className="cr-hint">O km está menor que o do último abastecimento ({kmText(prevKm!)}).</p>}
      <label className="cr-fl">Combustível</label>
      <div className="cr-chips">
        {FUELS.map((f) => (
          <button key={f.id} className={`cr-chip${fuel === f.id ? ' on' : ''}`} onClick={() => setFuel(f.id)}>
            {f.name}
          </button>
        ))}
      </div>
      <button className={`cr-full${full ? ' on' : ''}`} onClick={() => setFull(!full)} aria-pressed={full}>
        <span className="cr-box">{full ? '✓' : ''}</span>
        <span>
          <b>Completei o tanque</b>
          <small>O consumo é calculado de um tanque cheio até o próximo</small>
        </span>
      </button>
      <div className="cr-g2">
        <div>
          <label className="cr-fl">Data</label>
          <DateField value={date} onChange={setDate} max={todayIso()} />
        </div>
        <div>
          <label className="cr-fl">Posto</label>
          <input className="cr-inp" placeholder="ex.: Shell" value={place} onChange={(e) => setPlace(e.target.value)} maxLength={60} />
        </div>
      </div>
      {err && <p className="cr-err">{err}</p>}
      <button className="cr-go" disabled={busy || reading || !ok} onClick={save}>
        {fT ? `Salvar · ${brl(Math.round(fT * 100) / 100)}` : 'Salvar abastecimento'}
      </button>
      {!ok && !reading && <p className="cr-hint">Preencha pelo menos dois: litros, total ou preço por litro.</p>}
      <p className="cr-note">Sem o km não dá para calcular o consumo, mas o gasto entra na conta.</p>
    </Sheet>
  );
}

/* ---------------- Cartão de consumo ---------------- */
export function FuelCard({ st, onAdd, onOpen, onCompare, limit = 3 }: { st: CarStatus; onAdd: () => void; onOpen: (f: CarFuel) => void; onCompare?: () => void; limit?: number }) {
  const f = st.fuel;
  const tanks = (f?.fills ?? []).filter((x) => x.kmL !== null).slice(0, 10).reverse();
  const max = Math.max(1, ...tanks.map((t) => t.kmL!));
  const min = Math.min(...tanks.map((t) => t.kmL!), max);
  return (
    <div className="cr-card">
      <div className="cr-label">
        Consumo
        <button onClick={onAdd}>
          <Plus size={13} style={{ display: 'inline', verticalAlign: '-2px' }} /> Abastecer
        </button>
      </div>
      {!f || f.fills.length === 0 ? (
        <p className="cr-empty">Registre os abastecimentos com o tanque cheio que eu calculo o consumo e o gasto por km.</p>
      ) : (
        <>
          <div className="cr-kml">
            <div>
              <b>
                {f.avgKmL !== null ? dec1(f.avgKmL) : '—'}
                <em>km/l</em>
              </b>
              <span>{f.avgKmL !== null ? `média · último ${f.lastKmL !== null ? dec1(f.lastKmL) : '—'}` : 'falta um tanque cheio com km'}</span>
            </div>
            {tanks.length > 1 && (
              <div className="cr-spark" aria-label="Consumo por tanque">
                {tanks.map((t) => (
                  <i key={t.id} style={{ height: `${20 + ((t.kmL! - min) / Math.max(0.1, max - min)) * 80}%` }} title={`${dec1(t.kmL!)} km/l`} />
                ))}
              </div>
            )}
          </div>
          <div className="cr-fmets">
            <span>
              <small>No mês</small>
              {brl(Math.round(f.monthCost))}
            </span>
            <span>
              <small>Por km</small>
              {f.costPerKm !== null ? brl(Math.round(f.costPerKm * 100) / 100) : '—'}
            </span>
            <span>
              <small>Último litro</small>
              {brl(f.fills[0]!.price)}
            </span>
          </div>
          {f.ethanolMax !== null && (
            <button className="cr-tipbtn" onClick={onCompare}>
              <Fuel size={16} />
              <span>
                Etanol compensa até <b>{brl(Math.round(f.ethanolMax * 100) / 100)}</b> {f.gasKmL != null && f.ethKmL != null ? 'no seu carro' : 'o litro'} ({Math.round(f.ethanolRatio * 100)}% da gasolina)
              </span>
              <em>Comparar ›</em>
            </button>
          )}
          {f.fills.slice(0, limit).map((x) => (
            <button key={x.id} className="cr-hist" onClick={() => onOpen(x)}>
              <span>{dm(x.date)}</span>
              <span style={{ minWidth: 0 }}>
                <span className="cr-one">
                  {br(x.liters, 1)} L de {fuelName(x.fuel).toLowerCase()}
                  {x.place ? ` · ${x.place}` : ''}
                </span>
                <small>{[x.km !== null ? kmText(x.km) : null, x.kmL !== null ? `${dec1(x.kmL)} km/l` : x.full ? null : 'tanque parcial', x.photo ? '📎 foto' : null].filter(Boolean).join(' · ')}</small>
              </span>
              <b>{brl(x.total)}</b>
            </button>
          ))}
        </>
      )}
    </div>
  );
}

/* ---------------- Ver um abastecimento ---------------- */
export function FuelRecordSheet({ rec, onClose }: { rec: CarFuel; onClose: () => void }) {
  const { busy, err, run } = useSave();
  const [confirm, setConfirm] = useState(false);
  return (
    <Sheet title="Abastecimento" onClose={onClose}>
      <div className="cr-line">
        <span>Data</span>
        <b>{rec.date.split('-').reverse().join('/')}</b>
      </div>
      <div className="cr-line">
        <span>Combustível</span>
        <b>
          {br(rec.liters, 3)} L de {fuelName(rec.fuel).toLowerCase()}
        </b>
      </div>
      <div className="cr-line">
        <span>Total</span>
        <b>
          {brl(rec.total)} · {brl(rec.price)}/L
        </b>
      </div>
      {rec.km !== null && (
        <div className="cr-line">
          <span>Km</span>
          <b>{kmText(rec.km)}</b>
        </div>
      )}
      {rec.kmL !== null && (
        <div className="cr-line">
          <span>Consumo do tanque</span>
          <b>{dec1(rec.kmL)} km/l</b>
        </div>
      )}
      {rec.place && (
        <div className="cr-line">
          <span>Posto</span>
          <b>{rec.place}</b>
        </div>
      )}
      {rec.photo && <img className="cr-photo" src={`/api/car/fuel/${rec.id}/photo`} alt="Visor da bomba" />}
      {err && <p className="cr-err">{err}</p>}
      <button className="cr-ghost danger" disabled={busy} onClick={() => (confirm ? run(() => api<CarStatus>(`/api/car/fuel/${rec.id}`, { method: 'DELETE' }), onClose) : setConfirm(true))}>
        {confirm ? 'Toque de novo para apagar' : 'Apagar abastecimento'}
      </button>
    </Sheet>
  );
}
