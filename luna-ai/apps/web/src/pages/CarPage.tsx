import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Smartphone } from 'lucide-react';
import { CarInstallSheet } from '../components/car/CarInstall';
import { Page } from '../components/Layout';
import { PageHeader } from '../components/ui';
import { CarView } from '../components/car/CarView';
import { PageLiveBackground, useLiveGlass } from '../backgrounds/LiveBackground';
import { useSettings } from '../stores/settings';

/** Carro: plano de manutenção, km, serviços e gastos (tablet e navegador) */
export default function CarPage() {
  const [q] = useSearchParams();
  const glass = useLiveGlass();
  const [install, setInstall] = useState(false);
  // Fundo animado e vidro da tela inicial, no tema Painel (o mesmo que estiver escolhido em Ajustes)
  const painel = useSettings((s) => s.theme === 'painel');
  return (
    <Page>
      {painel && <PageLiveBackground />}
      <div className={`relative z-[1]${painel && glass ? ' cr-glass' : ''}`}>
        <PageHeader
          title="Carro"
          subtitle="Manutenção, km e gastos"
          action={
            <button className="cr-btn" style={{ padding: '9px 13px' }} onClick={() => setInstall(true)}>
              <Smartphone size={16} /> App no celular
            </button>
          }
        />
        <CarView startKm={q.get('km') === '1'} />
      </div>
      {install && <CarInstallSheet onClose={() => setInstall(false)} />}
    </Page>
  );
}
