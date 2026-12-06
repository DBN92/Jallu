import { useEffect, useRef } from 'react';
import { Check, CloudSun, Power } from 'lucide-react';
import { Toggle } from '../components/ui';
import { useSettings } from '../stores/settings';
import { LIVE_BGS, type LiveBgChoice, type LiveBgId } from './catalog';

/** Ajustes › Tema: fundo animado da tela inicial (fica salvo neste aparelho). */
export function LiveBgSettings({ inCarApp, appName = 'Carro' }: { inCarApp?: boolean; appName?: string } = {}) {
  const choice = useSettings((s) => s.liveBg);
  const setChoice = useSettings((s) => s.setLiveBg);
  const strength = useSettings((s) => s.liveBgStrength);
  const setStrength = useSettings((s) => s.setLiveBgStrength);
  const theme = useSettings((s) => s.theme);
  const glass = useSettings((s) => s.liveBgGlass);
  const setGlass = useSettings((s) => s.setLiveBgGlass);
  const calm = useSettings((s) => s.calmMotion);
  const Tile = ({ id, name, hint, children }: { id: LiveBgChoice; name: string; hint: string; children: React.ReactNode }) => {
    const on = choice === id;
    return (
      <button
        onClick={() => setChoice(id)}
        aria-pressed={on}
        className={`relative overflow-hidden rounded-2xl bg-[#070b14] text-left transition active:scale-[0.98] ${on ? 'ring-2 ring-[#a5f3fc]' : 'ring-1 ring-white/10'}`}
      >
        <div className="relative h-20 overflow-hidden">{children}</div>
        <div className="px-3 py-2">
          <p className="flex items-center gap-1.5 truncate text-sm font-semibold text-white">
            {name}
            {on && (
              <span className="grid h-4 w-4 flex-none place-items-center rounded-full bg-[#a5f3fc] text-[#070b14]">
                <Check className="h-3 w-3" />
              </span>
            )}
          </p>
          <p className="truncate text-[11px] text-white/45">{hint}</p>
        </div>
      </button>
    );
  };
  return (
    <div className={inCarApp ? '' : 'border-t border-white/5 px-4 py-3'}>
      <p className="text-sm text-white">Fundo animado</p>
      <p className="text-xs text-white/45">
        {inCarApp ? (
          `Movimento atrás dos cartões do app ${appName}. Fica salvo só neste app.`
        ) : (
          <>
            Movimento atrás dos cartões da tela inicial, no tema Painel. Fica salvo só neste aparelho.
            {theme !== 'painel' && <span className="text-amber-200/80"> Escolha o tema Painel acima para ver.</span>}
          </>
        )}
      </p>
      <div className={`mt-3 grid grid-cols-2 gap-2.5 ${inCarApp ? '' : 'sm:grid-cols-4'}`}>
        <Tile id="off" name="Desligado" hint="fundo parado">
          <div className="grid h-full place-items-center text-white/30">
            <Power className="h-6 w-6" />
          </div>
        </Tile>
        <Tile id="auto" name="Conforme o tempo" hint="muda com o clima">
          <div className="grid h-full place-items-center text-[#a5f3fc]" style={{ background: 'radial-gradient(80px 60px at 30% 30%, #38bdf833, transparent), radial-gradient(90px 60px at 80% 80%, #2dd4bf33, transparent)' }}>
            <CloudSun className="h-7 w-7" />
          </div>
        </Tile>
        {LIVE_BGS.map((b) => (
          <Tile key={b.id} id={b.id} name={b.name} hint={b.hint}>
            <Thumb id={b.id} />
          </Tile>
        ))}
      </div>
      {choice === 'auto' && <p className="mt-2 text-xs text-white/45">Chuva → Tempestade · céu limpo de dia → Aurora · de noite → Nebulosa · nublado → Luz líquida.</p>}
      {choice !== 'off' && (
        <div className="mt-3 flex items-center justify-between gap-3">
          <p className="text-sm text-white">Intensidade</p>
          <div className="flex rounded-full bg-white/5 p-1 ring-1 ring-white/10">
            {(['suave', 'forte'] as const).map((s) => (
              <button key={s} onClick={() => setStrength(s)} className={`rounded-full px-4 py-1.5 text-sm transition ${strength === s ? 'bg-[#a5f3fc] text-[#070b14]' : 'text-white/60'}`}>
                {s === 'suave' ? 'Suave' : 'Forte'}
              </button>
            ))}
          </div>
        </div>
      )}
      {choice !== 'off' && (
        <div className="mt-3 flex items-center justify-between gap-3">
          <div>
            <p className="text-sm text-white">Vidro nos botões</p>
            <p className="text-xs text-white/45">{calm ? 'Desligado enquanto “Reduzir animações” estiver ligado.' : 'O fundo aparece embaçado atrás dos botões. Desligue se o aparelho ficar lento.'}</p>
          </div>
          <Toggle label="Vidro nos botões" checked={glass} onChange={setGlass} />
        </div>
      )}
    </div>
  );
}

/** Miniatura parada (um quadro só) do fundo, para escolher sem pesar a tela de ajustes */
function Thumb({ id }: { id: LiveBgId }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = ref.current;
    if (!box) return;
    let stop: (() => void) | undefined;
    let alive = true;
    void import('./engines').then(({ startLiveBg }) => {
      if (alive) stop = startLiveBg(id, { box, host: box, still: true });
    });
    return () => {
      alive = false;
      stop?.();
    };
  }, [id]);
  return <div ref={ref} className="absolute inset-0" />;
}
