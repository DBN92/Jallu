import { useState } from 'react';
import { brl, dec1, type CarFuelStats, type CarStatus } from '../../stores/car';
import { Sheet, money } from './CarSheets';

export interface FuelCompare {
  winner: 'etanol' | 'gasolina' | 'empate';
  real: boolean;
  ratio: number;
  ethanolMax: number;
  gasPerKm: number | null;
  ethPerKm: number | null;
  saving: number | null;
}
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Mesma conta do servidor (car.fuel.ts → compareFuel): o etanol rende `ratio` da gasolina; até 2% é empate */
export function compareFuel(f: Pick<CarFuelStats, 'ethanolRatio'> & { gasKmL?: number | null; ethKmL?: number | null; tankL?: number | null }, gas: number, eth: number): FuelCompare {
  const ratio = f.ethanolRatio;
  const gK = f.gasKmL ?? null;
  const gasPerKm = gK ? gas / gK : null;
  const ethPerKm = gK ? eth / (gK * ratio) : null;
  const diff = (eth / ratio - gas) / gas;
  const winner = Math.abs(diff) < 0.02 ? 'empate' : diff < 0 ? 'etanol' : 'gasolina';
  let saving: number | null = null;
  if (winner !== 'empate' && gasPerKm != null && ethPerKm != null && f.tankL) saving = Math.round(f.tankL * (winner === 'etanol' ? gK! * ratio : gK!) * Math.abs(gasPerKm - ethPerKm));
  return { winner, real: gK != null && f.ethKmL != null, ratio, ethanolMax: r2(gas * ratio), gasPerKm: gasPerKm != null ? r2(gasPerKm) : null, ethPerKm: ethPerKm != null ? r2(ethPerKm) : null, saving };
}

const priceText = (n: number | null | undefined) => (n ? n.toFixed(2).replace('.', ',') : '');
const perKm = (n: number) => `${brl(n)}/km`;

/** Carro › Etanol ou gasolina? Os preços da bomba e a conta pelo consumo do carro */
export function FuelCompareSheet({ st, onClose }: { st: CarStatus; onClose: () => void }) {
  const f = st.fuel!;
  const [gas, setGas] = useState(priceText(f.lastGasPrice ?? f.fills.find((x) => x.fuel === 'gasolina')?.price));
  const [eth, setEth] = useState('');
  const g = money(gas);
  const e = money(eth);
  const ok = g != null && e != null && g >= 1 && g <= 20 && e >= 1 && e <= 20;
  const c = ok ? compareFuel(f, g, e) : null;
  const model = st.car?.model.split(' ').slice(-1)[0] ?? 'carro';
  const max = c && c.gasPerKm != null ? Math.max(c.gasPerKm, c.ethPerKm!) : 1;
  return (
    <Sheet title="Etanol ou gasolina?" onClose={onClose}>
      <div className="cr-g2">
        <div>
          <label className="cr-fl">Gasolina (R$/L)</label>
          <input className="cr-inp" inputMode="decimal" placeholder="0,00" value={gas} onChange={(ev) => setGas(ev.target.value)} />
        </div>
        <div>
          <label className="cr-fl">Etanol (R$/L)</label>
          <input className="cr-inp" inputMode="decimal" placeholder="0,00" value={eth} onChange={(ev) => setEth(ev.target.value)} autoFocus />
        </div>
      </div>
      {c ? (
        <div className="cr-verdict">
          <small>No seu {model}, hoje</small>
          <b>{c.winner === 'empate' ? 'Tanto faz' : `Abasteça com ${c.winner}`}</b>
          <p>
            {c.winner === 'empate' ? (
              <>A diferença é menor que 2%. Etanol compensa até {brl(c.ethanolMax)}.</>
            ) : c.gasPerKm != null ? (
              <>
                <strong>{perKm(c.winner === 'etanol' ? c.ethPerKm! : c.gasPerKm)}</strong> contra {perKm(c.winner === 'etanol' ? c.gasPerKm : c.ethPerKm!)}
                {c.saving ? (
                  <>
                    {' '}
                    · economia de uns <strong>{brl(c.saving)}</strong> num tanque de {f.tankL} L
                  </>
                ) : c.winner === 'gasolina' ? (
                  ` · o etanol só compensa até ${brl(c.ethanolMax)}`
                ) : null}
              </>
            ) : (
              <>Etanol compensa até {brl(c.ethanolMax)}.</>
            )}
          </p>
          {c.gasPerKm != null && (
            <div className="cr-vs">
              {(
                [
                  ['Etanol', c.ethPerKm!, c.winner !== 'etanol'],
                  ['Gasolina', c.gasPerKm, c.winner !== 'gasolina'],
                ] as const
              ).map(([n, v, lose]) => (
                <div key={n} className={lose ? 'lose' : ''}>
                  <span>{n}</span>
                  <i>
                    <i style={{ width: `${Math.round((v / max) * 100)}%` }} />
                  </i>
                  <b>{perKm(v)}</b>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <p className="cr-note">Digite o preço do litro dos dois, como está na bomba.</p>
      )}
      <p className="cr-note">
        {f.gasKmL != null && f.ethKmL != null ? (
          <>
            Pelo consumo real do seu carro: <b>gasolina {dec1(f.gasKmL)} km/l</b> ({f.gasTanks} {f.gasTanks === 1 ? 'tanque' : 'tanques'}) e <b>etanol {dec1(f.ethKmL)} km/l</b> ({f.ethTanks} {f.ethTanks === 1 ? 'tanque' : 'tanques'}). Quanto mais tanques cheios você anotar, mais certa fica a conta.
          </>
        ) : (
          <>
            Por enquanto uso a <b>regra dos 70%</b>
            {f.gasKmL != null ? ` (gasolina ${dec1(f.gasKmL)} km/l no seu carro)` : ''}. Anote dois tanques cheios de etanol, com o km, e eu passo a usar o consumo real do seu carro.
          </>
        )}
      </p>
      <p className="cr-note">Também dá para perguntar à Luna: “etanol a 4,19 e gasolina a 6,29, qual compensa?”</p>
    </Sheet>
  );
}
