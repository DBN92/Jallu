import { Battery, CarFront, CircleGauge, Disc3, Droplet, FileText, Filter, Link2, ShieldCheck, Wind, Wrench, type LucideProps } from 'lucide-react';
import type { CarIcon } from '../../stores/car';

const MAP: Record<CarIcon, React.ComponentType<LucideProps>> = {
  droplet: Droplet,
  disc: Disc3,
  wrench: Wrench,
  brake: CircleGauge,
  battery: Battery,
  shield: ShieldCheck,
  file: FileText,
  filter: Filter,
  wind: Wind,
  belt: Link2,
  car: CarFront,
};

export function CarGlyph({ icon, size = 16 }: { icon: CarIcon; size?: number }) {
  const I = MAP[icon] ?? CarFront;
  return <I size={size} strokeWidth={1.8} />;
}
