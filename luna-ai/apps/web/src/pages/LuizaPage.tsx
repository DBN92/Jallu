import { useState } from 'react';
import { Bell, Settings2, Smartphone } from 'lucide-react';
import { CarInstallSheet } from '../components/car/CarInstall';
import { LUIZA_APP } from '../components/luiza/app';
import { Page } from '../components/Layout';
import { PageHeader } from '../components/ui';
import { LuizaView } from '../components/luiza/LuizaView';
import { SettingsSheet } from '../components/luiza/LuizaSheets';
import { AlertsSheet } from '../components/luiza/AlertsSheet';
import { PageLiveBackground, useLiveGlass } from '../backgrounds/LiveBackground';
import { useSettings } from '../stores/settings';
import { useLuiza } from '../stores/luiza';

/** Luiza no tablet e no navegador: tudo numa tela só */
export default function LuizaPage() {
  const glass = useLiveGlass();
  const [install, setInstall] = useState(false);
  const [cfg, setCfg] = useState(false);
  const [alerts, setAlerts] = useState(false);
  const painel = useSettings((s) => s.theme === 'painel');
  const st = useLuiza((s) => s.status);
  const g = st?.gestation;
  const sub = g ? `${g.daysLeft > 0 ? `Chega em ${g.daysLeft} ${g.daysLeft === 1 ? 'dia' : 'dias'} · ` : ''}${g.weeks} semanas e ${g.days} ${g.days === 1 ? 'dia' : 'dias'}` : st?.age ? st.age.text : 'Gestação, vacinas e crescimento';
  return (
    <Page wide>
      {painel && <PageLiveBackground />}
      <div className={`relative z-[1]${painel && glass ? ' cr-glass' : ''}`}>
        <PageHeader
          title={st?.profile.name ?? 'Luiza'}
          subtitle={sub}
          action={
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="cr-btn" style={{ padding: '9px 13px' }} onClick={() => setInstall(true)}>
                <Smartphone size={16} /> App no celular
              </button>
              <button className="cr-x" style={{ width: 40, height: 40 }} onClick={() => setAlerts(true)} aria-label="Avisos">
                <Bell size={17} />
              </button>
              <button className="cr-x" style={{ width: 40, height: 40 }} onClick={() => setCfg(true)} aria-label="Ajustes">
                <Settings2 size={17} />
              </button>
            </div>
          }
        />
        <LuizaView section="all" />
      </div>
      {install && <CarInstallSheet app={LUIZA_APP} onClose={() => setInstall(false)} />}
      {cfg && <SettingsSheet onClose={() => setCfg(false)} />}
      {alerts && <AlertsSheet onClose={() => setAlerts(false)} />}
    </Page>
  );
}
