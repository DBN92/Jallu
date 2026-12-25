import { useEffect, useRef, useState } from 'react';
import { Bell, ClipboardList, History, Home, MessageCircle, Sparkles } from 'lucide-react';
import type { ChatResponse } from '@luna/shared/types';
import { api, errorMessage } from '../services/api';
import { currentEndpoint, enablePush, pushSupport } from '../lib/push';
import { useCar } from '../stores/car';
import { CarView, type CarSection } from '../components/car/CarView';
import { Sheet } from '../components/car/CarSheets';
import { PageLiveBackground, useLiveGlass } from '../backgrounds/LiveBackground';
import { LiveBgSettings } from '../backgrounds/LiveBgSettings';
import { InstallGuide } from '../components/car/CarInstall';

/**
 * App separado do carro (“Carro” na tela de início do iPhone): abre direto no carro, com ícone
 * próprio e avisos só dele. Mesmo servidor e mesma conta da Luna.
 */
export default function CarApp() {
  const [tab, setTab] = useState<Exclude<CarSection, 'all'>>('home');
  const [talk, setTalk] = useState(false);
  const [look, setLook] = useState(false);
  const st = useCar((s) => s.status);
  const glass = useLiveGlass();
  const [askKm, setAskKm] = useAskKm(() => setTab('home'));
  useCarManifest();

  const TABS = [
    { k: 'home', label: 'Início', Icon: Home },
    { k: 'plan', label: 'Plano', Icon: ClipboardList },
    { k: 'history', label: 'Histórico', Icon: History },
  ] as const;
  const c = st?.car;
  return (
    <div className={`cr-app${glass ? ' cr-glass' : ''}`}>
      <PageLiveBackground />
      <div className="cr-app-body">
        <div className="cr-head">
          <div>
            <h1>{tab === 'home' ? (c?.nickname ?? 'Carro') : tab === 'plan' ? 'Plano' : 'Histórico'}</h1>
            <p>{tab === 'home' ? (c ? c.model : 'Manutenção, km e gastos') : tab === 'plan' ? 'O que vence e quando' : 'Serviços e gastos'}</p>
          </div>
          {/* Cada app da tela de início do iPhone guarda os próprios ajustes: o fundo se escolhe aqui */}
          <button className="cr-x" onClick={() => setLook(true)} aria-label="Fundo animado">
            <Sparkles size={17} />
          </button>
        </div>
        <InstallGuide />
        <PushAsk />
        <CarView key={`${tab}:${askKm}`} section={tab} startKm={askKm > 0} />
      </div>
      <nav className="cr-bar-app">
        <button className="cr-mic" onClick={() => setTalk(true)} aria-label="Falar com a Luna">
          <MessageCircle size={22} />
        </button>
        <span className="cr-talk">Falar</span>
        <div className="cr-apptabs">
          {TABS.map(({ k, label, Icon }) => (
            <button key={k} className={tab === k ? 'on' : ''} onClick={() => (setAskKm(0), setTab(k))}>
              <Icon size={21} />
              {label}
            </button>
          ))}
        </div>
      </nav>
      {talk && <TalkSheet onClose={() => setTalk(false)} />}
      {look && (
        <Sheet title="Fundo" onClose={() => setLook(false)}>
          <LiveBgSettings inCarApp />
        </Sheet>
      )}
    </div>
  );
}

/** Aviso “Quantos km está marcando?” (?km=1): abre direto na folha do km, com o app fechado ou já aberto */
function useAskKm(goHome: () => void) {
  const state = useState(() => (new URLSearchParams(location.search).get('km') === '1' ? 1 : 0));
  const set = state[1];
  const home = useRef(goHome);
  home.current = goHome;
  useEffect(() => {
    if (new URLSearchParams(location.search).has('km')) history.replaceState(null, '', location.pathname);
    const onMsg = (e: MessageEvent) => {
      const d = e.data as { type?: string; url?: string } | null;
      if (d?.type !== 'luna-open' || !d.url || new URL(d.url, location.origin).searchParams.get('km') !== '1') return;
      home.current();
      set((n) => n + 1);
    };
    navigator.serviceWorker?.addEventListener('message', onMsg);
    return () => navigator.serviceWorker?.removeEventListener('message', onMsg);
  }, [set]);
  return state;
}

/** Troca o manifesto, o ícone e o nome para que “Adicionar à Tela de Início” crie o app “Carro” */
function useCarManifest() {
  useEffect(() => {
    const set = (sel: string, attr: string, val: string) => {
      const el = document.querySelector(sel);
      const old = el?.getAttribute(attr) ?? null;
      el?.setAttribute(attr, val);
      return () => old !== null && el?.setAttribute(attr, old);
    };
    const undo = [
      set('link[rel="manifest"]', 'href', '/carro.webmanifest'),
      set('link[rel="apple-touch-icon"]', 'href', '/carro/icon-180.png'),
      set('meta[name="apple-mobile-web-app-title"]', 'content', 'Carro'),
      set('meta[name="theme-color"]', 'content', '#070b14'),
    ];
    const title = document.title;
    document.title = 'Carro';
    return () => {
      undo.forEach((u) => u());
      document.title = title;
    };
  }, []);
}

/** Convite para ligar os avisos deste app (troca de óleo, seguro, IPVA…) */
function PushAsk() {
  const [show, setShow] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let off = false;
    try {
      if (localStorage.getItem('carro-push-skip')) return;
    } catch {
      /* sem armazenamento */
    }
    if (!pushSupport().ok) return;
    void currentEndpoint().then((e) => !off && setShow(!e || Notification.permission !== 'granted'));
    return () => {
      off = true;
    };
  }, []);
  if (!show) return null;
  return (
    <div className="cr-card" style={{ marginBottom: 12, display: 'flex', gap: 12, alignItems: 'center' }}>
      <Bell size={20} style={{ color: '#a5f3fc', flex: 'none' }} />
      <div style={{ flex: 1, minWidth: 0, fontSize: 13.5 }}>
        Avisar quando chegar a hora da troca de óleo, do seguro e do IPVA?
        {err && <p className="cr-err">{err}</p>}
      </div>
      <button
        className="cr-chip on"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setErr(null);
          try {
            await enablePush();
            setShow(false);
          } catch (e) {
            setErr(errorMessage(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        Ativar
      </button>
      <button
        className="cr-x"
        aria-label="Agora não"
        onClick={() => {
          try {
            localStorage.setItem('carro-push-skip', '1');
          } catch {
            /* sem armazenamento */
          }
          setShow(false);
        }}
      >
        ✕
      </button>
    </div>
  );
}

/** Escrever (ou ditar pelo teclado do iPhone) para a Luna: “troquei o óleo hoje com 12.400 km” */
function TalkSheet({ onClose }: { onClose: () => void }) {
  const [msg, setMsg] = useState('');
  const [reply, setReply] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const send = async () => {
    if (!msg.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await api<ChatResponse>('/api/chat', { body: { message: msg.trim(), channel: 'text' } });
      setReply(r.reply);
      setMsg('');
      void useCar.getState().load();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet title="Falar com a Luna" onClose={onClose}>
      <textarea
        ref={ref}
        className="cr-inp"
        rows={3}
        placeholder="ex.: troquei o óleo hoje com 12.400 km, paguei 280"
        value={msg}
        onChange={(e) => setMsg(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), void send())}
        style={{ resize: 'none' }}
      />
      {reply && <div className="cr-reply">{reply}</div>}
      {err && <p className="cr-err">{err}</p>}
      <button className="cr-go" disabled={busy || !msg.trim()} onClick={() => void send()}>
        {busy ? 'Pensando…' : 'Enviar'}
      </button>
      <p className="cr-note">Dica: o microfone do teclado do iPhone dita o texto.</p>
    </Sheet>
  );
}
