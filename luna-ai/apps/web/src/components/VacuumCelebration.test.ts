import { beforeEach, describe, expect, it } from 'vitest';
import type { DeviceDto, VacuumInfo } from '@luna/shared';
import { useVacuumShow } from './VacuumCelebration';

const robot = (phase: VacuumInfo['phase'], entityId = 'vacuum.robo_xiaomi', name = 'Robô Xiaomi', totalCount?: number): DeviceDto =>
  ({
    entityId,
    name,
    domain: 'vacuum',
    vacuum: { phase, status: '', battery: 80, fanSpeed: 'Standard', fanSpeeds: [], can: { pause: true, stop: true, locate: true, fanSpeed: true, returnHome: true }, error: null, extras: totalCount === undefined ? null : { stats: { totalCount } } },
  }) as unknown as DeviceDto;
const xiaomi = (phase: VacuumInfo['phase'], total: number) => robot(phase, 'vacuum.robo_xiaomi', 'Robô Xiaomi', total);

describe('animação do aspirador', () => {
  beforeEach(() => useVacuumShow.setState({ queue: [], last: {}, total: {}, running: {}, dockedAt: {} }));

  it('mostra “começou” ao sair da base e “terminou” ao voltar para ela', () => {
    const s = useVacuumShow.getState();
    s.seed([robot('docked')]);
    s.observe(robot('cleaning'));
    expect(useVacuumShow.getState().queue.map((q) => q.mode)).toEqual(['start']);
    s.observe(robot('returning'));
    s.observe(robot('docked'));
    expect(useVacuumShow.getState().queue.map((q) => q.mode)).toEqual(['start', 'end']);
  });

  it('não repete ao continuar depois de pausar nem sem saber o estado anterior', () => {
    const s = useVacuumShow.getState();
    s.observe(robot('cleaning')); // primeira notícia, sem estado anterior
    s.observe(robot('paused'));
    s.observe(robot('cleaning')); // só continuou
    s.observe(robot('cleaning')); // mesma fase
    expect(useVacuumShow.getState().queue).toHaveLength(0);
  });

  it('enfileira os dois robôs e ignora outros aparelhos', () => {
    const s = useVacuumShow.getState();
    s.seed([robot('docked'), robot('docked', 'vacuum.neatsvor', 'Neatsvor')]);
    s.observe(robot('cleaning'));
    s.observe(robot('cleaning', 'vacuum.neatsvor', 'Neatsvor'));
    s.observe({ entityId: 'light.sala', name: 'Luz', vacuum: null } as unknown as DeviceDto);
    expect(useVacuumShow.getState().queue.map((q) => q.name)).toEqual(['Robô Xiaomi', 'Neatsvor']);
    s.done();
    expect(useVacuumShow.getState().queue.map((q) => q.name)).toEqual(['Neatsvor']);
  });

  it('robô com estação: voltar à base para lavar o pano não é “Casa limpa”; só quando o contador sobe', () => {
    const s = useVacuumShow.getState();
    const modes = () => useVacuumShow.getState().queue.map((q) => q.mode);
    s.seed([xiaomi('docked', 50)]);
    s.observe(xiaomi('cleaning', 50));
    expect(modes()).toEqual(['start']);
    for (let i = 0; i < 3; i++) {
      s.observe(xiaomi('returning', 50));
      s.observe(xiaomi('docked', 50)); // lavando o pano
      s.observe(xiaomi('cleaning', 50)); // continuou: sem novo “começou”
    }
    expect(modes()).toEqual(['start']);
    s.observe(xiaomi('returning', 50));
    s.observe(xiaomi('docked', 50));
    expect(modes()).toEqual(['start']);
    s.observe(xiaomi('docked', 51)); // terminou de verdade
    expect(modes()).toEqual(['start', 'end']);
    s.done();
    s.done();
    s.observe(xiaomi('cleaning', 51)); // nova limpeza
    expect(modes()).toEqual(['start']);
  });
});
