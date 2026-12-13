import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth, requireAdmin } from '../../middleware/auth';
import { UNIT_RE } from './systems.service';

const body = z.object({
  id: z.string().max(40).optional(),
  name: z.string().trim().min(1).max(40),
  emoji: z.string().max(8).default('🖥'),
  url: z
    .string()
    .trim()
    .max(300)
    .regex(/^https?:\/\/[^\s]+$/, 'Endereço deve começar com http:// ou https://')
    .nullable()
    .or(z.literal('').transform(() => null)),
  unit: z
    .string()
    .trim()
    .max(80)
    .regex(UNIT_RE, 'Nome do serviço inválido (ex.: beemash)')
    .nullable()
    .or(z.literal('').transform(() => null)),
});

/** Sistemas da casa: situação (todos que entram) e cadastro (só administrador). */
export async function systemsRoutes(app: FastifyInstance) {
  const { systems } = app.services;
  app.get('/api/systems', { preHandler: requireAuth }, async () => systems.status());
  // Cópia de segurança diária (null: ainda não configurada com scripts/backup-setup.sh)
  app.get('/api/backup', { preHandler: requireAuth }, async () => ({ backup: app.services.backup.status() }));
  app.put('/api/systems', { preHandler: requireAdmin }, async (req) => {
    const b = body.parse(req.body);
    if (!b.url && !b.unit) throw Object.assign(new Error('Informe o endereço ou o nome do serviço.'), { statusCode: 400 });
    return systems.save({ ...b, url: b.url ?? null, unit: b.unit ?? null });
  });
  app.delete('/api/systems/:id', { preHandler: requireAdmin }, async (req) => {
    systems.remove(z.object({ id: z.string().max(40) }).parse(req.params).id);
    return { ok: true };
  });
}
