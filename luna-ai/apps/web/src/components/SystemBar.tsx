import { useEffect, useState } from 'react';
import { Activity, Clock, Cpu, HardDrive, MemoryStick, Pause, Play, Thermometer, TriangleAlert } from 'lucide-react';
import { api } from '../services/api';
import { covered } from '../lib/smooth';
import { barItems, levelText, pinnedItem, POLL_MS, STALE_MS, type BarId, type BarItem, type ServerStatusDto } from '../lib/systemBar';
import { useSettings } from '../stores/settings';
import { Toggle } from './ui';

const ICON: Record<BarId, typeof Cpu> = { cpu: Cpu, memory: MemoryStick, temperature: Thermometer, disk: HardDrive, load: Activity, uptime: Clock };
const REDUCE = '(prefers-reduced-motion: reduce)';

/** Lê o servidor a cada 15 s, só com a tela à vista. Guarda a leitura anterior para a variação (▲▼). */
function useServerStatus() {
  const [data, setData] = useState<{ now: ServerStatusDto | null; before: ServerStatusDto | null; at: number; failed: boolean }>({ now: null, before: null, at: 0, failed: false });
  useEffect(() => {
    let alive = true;
    const load = () => {
      if (document.visibilityState !== 'visible' || covered()) return;
      api<ServerStatusDto>('/api/server/status').then(
        (s) => alive && setData((d) => ({ now: s, before: d.now, at: Date.now(), failed: false })),
        // uma falha solta mantém a última leitura; só depois de STALE_MS a barra avisa
        () => alive && setData((d) => (Date.now() - d.at > STALE_MS ? { ...d, failed: true } : d)),
      );
    };
    load();
    const t = window.setInterval(load, POLL_MS);
    document.addEventListener('visibilitychange', load);
    return () => {
      alive = false;
      window.clearInterval(t);
      document.removeEventListener('visibilitychange', load);
    };
  }, []);
  return data;
}

function useReducedMotion() {
  const calm = useSettings((s) => s.calmMotion);
  const [reduced, setReduced] = useState(() => window.matchMedia?.(REDUCE).matches === true);
  useEffect(() => {
    const m = window.matchMedia?.(REDUCE);
    if (!m) return;
    const on = () => setReduced(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return calm || reduced;
}

function Item({ item, pinned }: { item: BarItem; pinned?: boolean }) {
  const Icon = item.level === 'ok' ? ICON[item.id] : TriangleAlert;
  return (
    <span className={`sb-it ${item.level}`}>
      <Icon strokeWidth={1.8} aria-hidden="true" />
      <span>{item.name}</span>
      <b>{item.value}</b>
      {(pinned || item.detail) && <em>{pinned ? levelText(item.level) : item.detail}</em>}
    </span>
  );
}

/** Barra do sistema: saúde do servidor da casa rolando no topo do Painel, como cotação da bolsa. */
export function SystemBar() {
  const { now, before, at, failed } = useServerStatus();
  const paused = useSettings((s) => s.sysBarPaused);
  const setPaused = useSettings((s) => s.setSysBarPaused);
  const still = useReducedMotion() || !now; // parada: desliza com o dedo
  const items = barItems(now, before);
  const pin = pinnedItem(items);
  const rolling = items.filter((i) => i !== pin);
  const time = at ? new Date(at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }).replace(':', 'h') : null;
  return (
    <section className={`sb${still ? ' still' : ''}${paused ? ' off' : ''}`} aria-label="Sistema do servidor">
      {/* Só o nome e o nível: assim o leitor de tela fala uma vez, não a cada leitura */}
      <p className="sr-only" role="status">
        {failed ? 'Sem dados do servidor' : pin ? `${pin.name}: ${levelText(pin.level)}` : ''}
      </p>
      {failed ? (
        <p className="sb-msg">
          <TriangleAlert strokeWidth={1.8} aria-hidden="true" />
          <span>Sem dados do servidor{time ? ` · última leitura às ${time}` : ''}</span>
        </p>
      ) : (
        <>
          {pin && (
            <div className="sb-pin">
              <Item item={pin} pinned />
            </div>
          )}
          <div className="sb-view" tabIndex={still ? 0 : undefined}>
            <div className="sb-track">
              <div className="sb-group">{rolling.map((i) => <Item key={i.id} item={i} />)}</div>
              {!still && (
                <div className="sb-group" aria-hidden="true">
                  {rolling.map((i) => <Item key={i.id} item={i} />)}
                </div>
              )}
            </div>
          </div>
          {!still && (
            <button className="sb-btn" onClick={() => setPaused(!paused)} aria-label={paused ? 'Rolar a barra do sistema' : 'Pausar a barra do sistema'}>
              {paused ? <Play strokeWidth={1.8} /> : <Pause strokeWidth={1.8} />}
            </button>
          )}
        </>
      )}
    </section>
  );
}

/** Ajustes › Tema: liga a barra neste aparelho (vem desligada). */
export function SystemBarSettings() {
  const on = useSettings((s) => s.sysBar);
  const setOn = useSettings((s) => s.setSysBar);
  const theme = useSettings((s) => s.theme);
  return (
    <div className="flex items-center justify-between gap-3 border-t border-white/5 px-4 py-3">
      <div>
        <p className="text-sm text-white">Barra do sistema</p>
        <p className="text-xs text-white/45">
          Processador, memória, temperatura e disco do servidor rolando no topo da tela inicial, no tema Painel. Desligue se o aparelho ficar lento.
          {theme !== 'painel' && <span className="text-amber-200/80"> Escolha o tema Painel acima para ver.</span>}
        </p>
      </div>
      <Toggle label="Barra do sistema" checked={on} onChange={setOn} />
    </div>
  );
}
