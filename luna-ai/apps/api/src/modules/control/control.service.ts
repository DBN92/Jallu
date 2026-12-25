import { connect } from 'node:net';
import type { ServiceControlDto, ServiceControlListDto } from '@luna/shared';
import { AppError } from '../../lib/errors';

type Reply = { ok: boolean; items?: ServiceControlDto[]; code?: string; error?: string };
/** Envia um pedido ao ajudante luna-controle (infra/controle) e devolve a resposta */
export type ControlSend = (req: Record<string, unknown>) => Promise<Reply>;

export const socketSend =
  (path = '/run/luna-controle/controle.sock'): ControlSend =>
  (req) =>
    new Promise((done, fail) => {
      const s = connect(path);
      let data = '';
      s.setEncoding('utf8');
      s.setTimeout(25_000, () => s.destroy(new Error('timeout')));
      s.on('connect', () => s.write(`${JSON.stringify(req)}\n`));
      s.on('data', (d) => (data += d));
      s.on('error', fail);
      s.on('end', () => {
        try {
          done(JSON.parse(data) as Reply);
        } catch {
          fail(new Error('resposta inválida'));
        }
      });
    });

/** Liga e desliga os serviços do servidor. A lista permitida fica no ajudante, não aqui. */
export class ControlService {
  /** Sistemas (pelo nome) desligados de propósito: o monitor não avisa queda deles */
  private off = new Set<string>();

  constructor(private readonly send: ControlSend = socketSend()) {}

  async list(): Promise<ServiceControlListDto> {
    const r = await this.send({ op: 'list' }).catch(() => null);
    if (!r?.ok || !r.items) return { available: false, items: [] };
    this.off = new Set(r.items.filter((i) => i.system && i.last?.on === false).map((i) => i.system!));
    return { available: true, items: r.items };
  }

  async set(id: string, on: boolean, by: string, confirm?: string) {
    const { available, items } = await this.list();
    if (!available) throw new AppError(503, 'O controle dos serviços não está disponível no servidor.', 'controle_indisponivel');
    const item = items.find((i) => i.id === id);
    if (!item) throw new AppError(404, 'Serviço desconhecido.', 'servico_desconhecido');
    if (item.level === 'fixo') throw new AppError(403, 'Este serviço não pode ser desligado por aqui.', 'servico_fixo');
    if (!on && item.level === 'forte' && confirm !== item.name) throw new AppError(400, `Para desligar, confirme com o nome: ${item.name}`, 'confirmar');
    const r = await this.send({ op: 'set', id, on, by }).catch(() => null);
    if (!r) throw new AppError(503, 'O controle dos serviços não respondeu.', 'controle_indisponivel');
    if (!r.ok) throw new AppError(r.code === 'ocupado' ? 409 : 502, r.error ?? 'Não consegui mudar o serviço.', 'controle_falhou');
    return this.list();
  }

  /** Lê de novo quem está desligado de propósito (antes de avisar uma queda) */
  async isOff(system: string) {
    await this.list();
    return this.off.has(system);
  }
}
