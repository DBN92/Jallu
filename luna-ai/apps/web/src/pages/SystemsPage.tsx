import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import type { SystemStatusDto } from '@luna/shared/types';
import { api, errorMessage } from '../services/api';
import { Page } from '../components/Layout';
import { Banner, PageHeader } from '../components/ui';

interface ServerStatus {
  hostname: string;
  system: string;
  uptimeHours: number;
  cpu: { model: string; cores: number; usagePct: number | null };
  memory: { totalBytes: number; availableBytes: number; usedPct: number };
  temperatureC: number | null;
  disks: { mount: string; totalBytes: number; freeBytes: number; usedPct: number }[];
}

/** Saúde do servidor da casa (só leitura): processador, memória, temperatura e discos */
function ServerCard() {
  const [st, setSt] = useState<ServerStatus | null>(null);
  useEffect(() => {
    const load = () => document.visibilityState === 'visible' && api<ServerStatus>('/api/server/status').then(setSt, () => undefined);
    load();
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, []);
  if (!st) return null;
  const up = st.uptimeHours >= 48 ? `${Math.round(st.uptimeHours / 24)} dias` : `${Math.round(st.uptimeHours)} h`;
  return (
    <div className="sy-card sy-server">
      <div className="sy-server-head">
        <span className="sy-logo">🖥</span>
        <div className="min-w-0 flex-1">
          <b>Servidor · {st.hostname}</b>
          <p className="sy-mut truncate">
            {st.system} · ligado há {up}
          </p>
        </div>
      </div>
      <div className="sy-metrics">
        <div className="sy-metric">
          <small>Processador</small>
          <b>{st.cpu.usagePct !== null ? `${String(st.cpu.usagePct).replace('.', ',')}%` : '—'}</b>
          <small>{st.cpu.cores} núcleos</small>
        </div>
        <div className="sy-metric">
          <small>Memória</small>
          <b>{st.memory.usedPct}%</b>
          <small>
            {fmtBytes(st.memory.totalBytes - st.memory.availableBytes)} de {fmtBytes(st.memory.totalBytes)}
          </small>
        </div>
        <div className="sy-metric">
          <small>Temperatura</small>
          <b>{st.temperatureC !== null ? `${st.temperatureC} °C` : '—'}</b>
        </div>
        {st.disks.slice(0, 1).map((d) => (
          <div key={d.mount} className="sy-metric">
            <small>Disco {d.mount}</small>
            <b>{fmtBytes(d.freeBytes)} livres</b>
            <i className={`sy-bar ${d.usedPct > 85 ? 'warn' : ''}`}>
              <i style={{ width: `${d.usedPct}%` }} />
            </i>
          </div>
        ))}
      </div>
      {st.disks.length > 1 && (
        <div className="sy-disks">
          {st.disks.slice(1).map((d) => (
            <p key={d.mount} className="sy-row">
              <span>Disco {d.mount}</span>
              <b>
                {fmtBytes(d.freeBytes)} livres de {fmtBytes(d.totalBytes)}
              </b>
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

const STATE_LABEL: Record<SystemStatusDto['state'], string> = { ok: 'No ar', slow: 'Lento', down: 'Fora do ar', unknown: 'Verificando…' };

export function fmtBytes(b: number | null | undefined) {
  if (b == null) return '—';
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(1).replace('.', ',')} GB`;
  return `${Math.round(b / 1024 ** 2)} MB`;
}
/** “há 3 dias”, “há 5 h”, “há 12 min” */
export function since(iso: string | null | undefined) {
  if (!iso) return '—';
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  if (m < 1) return 'agora';
  if (m < 60) return `há ${m} min`;
  const h = Math.round(m / 60);
  return h < 48 ? `há ${h} h` : `há ${Math.round(h / 24)} dias`;
}
const uptime30 = (s: SystemStatusDto) => {
  const known = s.uptime30.filter((d) => d.pct !== null);
  if (!known.length) return null;
  return Math.round((known.reduce((a, d) => a + d.pct!, 0) / known.length) * 100) / 100;
};

/** Linha suave (SVG) de uma série com buracos (null) — 24 h de resposta ou memória */
function Spark({ values, color = '#a5f3fc', height = 110 }: { values: (number | null)[]; color?: string; height?: number }) {
  const nums = values.filter((v): v is number => v !== null);
  if (nums.length < 2) return <p className="sy-empty">Juntando dados… o gráfico aparece depois de algumas verificações.</p>;
  const max = Math.max(...nums) * 1.15 || 1;
  const w = 400;
  const step = w / (values.length - 1);
  let d = '';
  let area = '';
  let open = false;
  values.forEach((v, i) => {
    if (v === null) {
      open = false;
      return;
    }
    const x = (i * step).toFixed(1);
    const y = (height - (v / max) * (height - 8)).toFixed(1);
    d += `${open ? 'L' : 'M'}${x} ${y} `;
    area += `${open ? 'L' : `M${x} ${height} L`}${x} ${y} `;
    if (!open || i === values.length - 1 || values[i + 1] === null) area += `L${x} ${height} Z `;
    open = true;
  });
  return (
    <svg className="sy-spark" viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" aria-hidden>
      <path d={area} fill={color} opacity="0.14" />
      <path d={d} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Detail({ s }: { s: SystemStatusDto }) {
  const up = uptime30(s);
  const latNums = s.latency24.filter((v): v is number => v !== null);
  const avg = latNums.length ? Math.round(latNums.reduce((a, b) => a + b, 0) / latNums.length) : null;
  return (
    <div className="sy-detail">
      <div className="sy-card sy-head">
        <span className="sy-logo big">{s.emoji}</span>
        <div className="min-w-0 flex-1">
          <h2>{s.name}</h2>
          <p className="sy-mut truncate">
            {s.url ?? 'sem endereço'}
            {s.unit ? ` · serviço ${s.unit}` : ''}
          </p>
        </div>
        <div className="text-right">
          <span className={`sy-pill ${s.state}`}>
            <i />
            {s.state === 'ok' && s.service?.since ? `No ar ${since(s.service.since)}` : s.state === 'down' && s.downSince ? `Fora ${since(s.downSince)}` : STATE_LABEL[s.state]}
          </span>
          <p className="sy-mut mt-1">verificado {since(s.checkedAt)}</p>
        </div>
      </div>
      {s.error && s.state !== 'ok' && <p className="sy-alert">⚠ {s.error}</p>}
      <div className="sy-metrics">
        <div className="sy-metric">
          <small>Resposta agora</small>
          <b>{s.latencyMs !== null ? `${s.latencyMs} ms` : '—'}</b>
          <small>{avg !== null ? `média 24 h: ${avg} ms` : ' '}</small>
        </div>
        <div className="sy-metric">
          <small>No ar (30 dias)</small>
          <b>{up !== null ? `${String(up).replace('.', ',')}%` : '—'}</b>
          <i className="sy-bar">
            <i style={{ width: `${up ?? 0}%` }} />
          </i>
        </div>
        <div className="sy-metric">
          <small>Processador</small>
          <b>{s.service?.cpuPct != null ? `${String(s.service.cpuPct).replace('.', ',')}%` : '—'}</b>
          <i className={`sy-bar ${(s.service?.cpuPct ?? 0) > 80 ? 'warn' : ''}`}>
            <i style={{ width: `${Math.min(100, s.service?.cpuPct ?? 0)}%` }} />
          </i>
        </div>
        <div className="sy-metric">
          <small>Memória</small>
          <b>{fmtBytes(s.service?.memBytes)}</b>
          <small>{s.service?.tasks != null ? `${s.service.tasks} processos` : ' '}</small>
        </div>
      </div>
      <div className="sy-two">
        <div className="sy-card">
          <p className="sy-label">Tempo de resposta · 24 h</p>
          <Spark values={s.latency24} />
          <p className="sy-label mt-3">No ar · últimos 30 dias</p>
          <div className="sy-days">
            {s.uptime30.map((d) => (
              <i key={d.date} title={`${d.date.split('-').reverse().slice(0, 2).join('/')}: ${d.pct === null ? 'sem dados' : `${d.pct}% no ar`}`} className={d.pct === null ? 'none' : d.pct >= 99.5 ? 'ok' : d.pct >= 95 ? 'slow' : 'down'} />
            ))}
          </div>
        </div>
        <div className="sy-card">
          <p className="sy-label">Serviço no servidor</p>
          {s.service ? (
            <>
              <p className="sy-row">
                <span>Situação</span>
                <b className={s.service.active ? 'ok' : 'down'}>{s.service.active ? 'rodando' : s.service.sub || 'parado'}</b>
              </p>
              <p className="sy-row">
                <span>Rodando desde</span>
                <b>{s.service.since ? new Date(s.service.since).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'}</b>
              </p>
              <p className="sy-row">
                <span>Reinícios</span>
                <b>{s.service.restarts ?? '—'}</b>
              </p>
              <p className="sy-label mt-3">Memória · 24 h</p>
              <Spark values={s.mem24} color="#c4b5fd" height={70} />
            </>
          ) : (
            <p className="sy-empty">{s.unit ? `Não encontrei o serviço “${s.unit}” no servidor.` : 'Informe o nome do serviço em Ajustes › Sistemas para ver processador e memória.'}</p>
          )}
        </div>
      </div>
    </div>
  );
}

/** Sistemas da casa: no ar, tempo de resposta, disponibilidade e consumo no servidor. */
export default function SystemsPage() {
  const [list, setList] = useState<SystemStatusDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const load = () =>
    api<SystemStatusDto[]>('/api/systems').then(
      (r) => {
        setList(r);
        setError(null);
      },
      (e) => setError(errorMessage(e)),
    );
  useEffect(() => {
    void load();
    const t = setInterval(() => document.visibilityState === 'visible' && void load(), 30_000);
    return () => clearInterval(t);
  }, []);
  const up = list?.filter((s) => s.state === 'ok' || s.state === 'slow').length ?? 0;
  const cur = list?.find((s) => s.id === sel) ?? list?.[0] ?? null;
  return (
    <Page>
      <PageHeader
        title="Sistemas"
        subtitle={list ? (list.length ? `${up} de ${list.length} no ar` : 'Nenhum sistema cadastrado') : 'Carregando…'}
        action={
          <button onClick={() => void load()} className="glass rounded-full p-2 text-white/70" aria-label="Atualizar">
            <RefreshCw className="h-4 w-4" />
          </button>
        }
      />
      {error && <Banner>{error}</Banner>}
      <ServerCard />
      {list && !list.length && (
        <div className="sy-card sy-empty-card">
          <p>Cadastre os sistemas que você quer acompanhar (endereço e, se rodar no servidor, o nome do serviço).</p>
          <Link to="/configuracoes#sistemas" className="sy-btn">
            Ir para Ajustes › Sistemas
          </Link>
        </div>
      )}
      {list && list.length > 0 && (
        <div className="sy-grid">
          <div className="sy-list">
            {list.map((s) => (
              <button key={s.id} className={`sy-item ${cur?.id === s.id ? 'on' : ''}`} onClick={() => setSel(s.id)}>
                <span className="sy-logo">{s.emoji}</span>
                <span className="min-w-0 flex-1 text-left">
                  <b>{s.name}</b>
                  <small>{s.state === 'down' ? (s.error ?? 'fora do ar') : s.latencyMs !== null ? `${s.latencyMs} ms` : s.service ? fmtBytes(s.service.memBytes) : STATE_LABEL[s.state]}</small>
                </span>
                <i className={`sy-dot ${s.state}`} />
              </button>
            ))}
            <Link to="/configuracoes#sistemas" className="sy-item add">
              + adicionar sistema
            </Link>
          </div>
          {cur && <Detail s={cur} />}
        </div>
      )}
    </Page>
  );
}
