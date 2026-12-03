import { useSearchParams } from 'react-router-dom';
import { Page } from '../components/Layout';
import { PageHeader } from '../components/ui';
import { CarView } from '../components/car/CarView';

/** Carro: plano de manutenção, km, serviços e gastos (tablet e navegador) */
export default function CarPage() {
  const [q] = useSearchParams();
  return (
    <Page>
      <PageHeader title="Carro" subtitle="Manutenção, km e gastos" />
      <CarView startKm={q.get('km') === '1'} />
    </Page>
  );
}
