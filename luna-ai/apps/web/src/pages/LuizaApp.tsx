import { useEffect, useRef, useState } from 'react';
import { Bell, ChartLine, Heart, Home, ListChecks, MessageCircle, Settings2, Star } from 'lucide-react';
import type { ChatResponse } from '@luna/shared/types';
import { api, errorMessage } from '../services/api';
import { currentEndpoint, enablePush, pushSupport } from '../lib/push';
import { useLuiza } from '../stores/luiza';
import { LuizaView, type LuizaSection } from '../components/luiza/LuizaView';
import { SettingsSheet, Sheet } from '../components/luiza/LuizaSheets';
import { CameraViewer } from '../components/CameraViewer';
import { AlertsSheet } from '../components/luiza/AlertsSheet';
import { PageLiveBackground, useLiveGlass } from '../backgrounds/LiveBackground';
import { InstallGuide } from '../components/car/CarInstall';
import { LUIZA_APP } from '../components/luiza/app';

/**
 * App separado da Luiza (“Luiza” na tela de início dos iPhones da mamãe e do papai): ícone e
 * avisos próprios, mesma conta e mesmo servidor da Luna.
 */
export default function LuizaApp() {
  const [tab, setTab] = useState<Exclude<LuizaSection, 'all'>>('home');
  const [talk, setTalk] = useState(false);
  const [cfg, setCfg] = useState(false);
  const [alerts, setAlerts] = useState(false);
  const st = useLuiza((s) => s.status);
  const glass = useLiveGlass();
  useAppManifest();
  const baby = st?.phase === 'bebe';
  const name = st?.profile.name ?? 'Luiza';
  type Tab = Exclude<LuizaSection, 'all'>;
  const TABS: { k: Tab; label: string; Icon: typeof Home }[] = [
    { k: 'home', label: 'Início', Icon: Home },
    { k: 'saude', label: 'Saúde', Icon: Heart },
    baby ? { k: 'cresc', label: 'Cresc.', Icon: ChartLine } : { k: 'preparar', label: 'Preparar', Icon: ListChecks },
    { k: 'marcos', label: 'Marcos', Icon: Star },
  ];
  // Nasceu: a aba Preparar vira Crescimento
  useEffect(() => {
    if (baby && tab === 'preparar') setTab('cresc');
    if (!baby && tab === 'cresc') setTab('preparar');
  }, [baby, tab]);
  const g = st?.gestation;
  // Aba nova começa do alto
  useEffect(() => {
    const b = document.querySelector('.cr-app-body');
    if (b) b.scrollTop = 0;
  }, [tab]);
  const sub: Record<typeof tab, string> = {
    home: g ? (g.daysLeft > 1 ? `Chega em ${g.daysLeft} dias` : g.daysLeft === 1 ? 'Chega amanhã' : g.daysLeft === 0 ? 'Data prevista: hoje' : `${g.weeks} semanas e ${g.days} dias`) : st?.age ? st.age.text : 'Gestação, vacinas e crescimento',
    saude: baby ? 'Vacinas, remédios e consultas' : 'Vacinas e consultas',
    preparar: st?.profile.due ? `Tudo pronto antes de ${st.profile.due.slice(8, 10)}/${st.profile.due.slice(5, 7)}` : 'Mala e primeiros dias',
    cresc: 'Peso, altura e cabeça',
    marcos: 'Momentos para guardar',
  };
  const title = { home: name, saude: 'Saúde', preparar: 'Preparar', cresc: 'Crescimento', marcos: 'Marcos' }[tab];
  return (
    <div className={`cr-app${glass ? ' cr-glass' : ''}`}>
      <PageLiveBackground />
      <div className="cr-app-body">
        <div className="cr-head">
          <div>
            <h1>{title}</h1>
            <p>{sub[tab]}</p>
          </div>
          <span className="lz-headbtns">
            <button className="cr-x" onClick={() => setAlerts(true)} aria-label="Avisos">
              <Bell size={17} />
            </button>
            <button className="cr-x" onClick={() => setCfg(true)} aria-label="Ajustes">
              <Settings2 size={17} />
            </button>
          </span>
        </div>
        <InstallGuide app={LUIZA_APP} />
        <PushAsk />
        <LuizaView key={tab} section={tab} />
      </div>
      <nav className="cr-bar-app">
        <button className="cr-mic" onClick={() => setTalk(true)} aria-label="Falar com a Luna">
          <MessageCircle size={22} />
        </button>
        <span className="cr-talk">Falar</span>
        <div className="cr-apptabs">
          {TABS.map(({ k, label, Icon }) => (
            <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
              <Icon size={21} />
              {label}
            </button>
          ))}
        </div>
      </nav>
      {talk && <TalkSheet onClose={() => setTalk(false)} />}
      {cfg && <SettingsSheet inApp onClose={() => setCfg(false)} />}
      <CameraViewer />
      {alerts && <AlertsSheet onClose={() => setAlerts(false)} />}
    </div>
  );
}

/** Troca o manifesto, o ícone e o nome para que “Adicionar à Tela de Início” crie o app “Luiza” */
function useAppManifest() {
  useEffect(() => {
    const set = (sel: string, attr: string, val: string) => {
      const el = document.querySelector(sel);
      const old = el?.getAttribute(attr) ?? null;
      el?.setAttribute(attr, val);
      return () => old !== null && el?.setAttribute(attr, old);
    };
    const undo = [
      set('link[rel="manifest"]', 'href', '/luiza.webmanifest'),
      set('link[rel="apple-touch-icon"]', 'href', '/luiza/icon-180.png'),
      set('meta[name="apple-mobile-web-app-title"]', 'content', 'Luiza'),
      set('meta[name="theme-color"]', 'content', '#070b14'),
    ];
    const title = document.title;
    document.title = 'Luiza';
    return () => {
      undo.forEach((u) => u());
      document.title = title;
    };
  }, []);
}

/** Convite para ligar os avisos deste app (consultas, vacinas, remédios) */
function PushAsk() {
  const [show, setShow] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let off = false;
    try {
      if (localStorage.getItem('luiza-push-skip')) return;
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
        Avisar neste iPhone das consultas, remédios e mamadas?
        {err && <p className="cr-err">{err}</p>}
      </div>
      <button
        className="cr-chip on"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setErr(null);
          try {
            await enablePush('Luiza');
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
            localStorage.setItem('luiza-push-skip', '1');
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

/** Escrever (ou ditar pelo teclado do iPhone) para a Luna: “ela mamou agora no peito direito” */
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
      void useLuiza.getState().load();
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
        placeholder="ex.: pergunta pra obstetra se pode tomar café"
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
