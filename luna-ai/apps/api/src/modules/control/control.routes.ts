import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAdmin } from '../../middleware/auth';

/** Liga e desliga serviços do servidor: só administrador, com sessão da tela e CSRF. */
export async function controlRoutes(app: FastifyInstance) {
  const { control } = app.services;
  app.get('/api/service-control', { preHandler: requireAdmin }, async () => control.list());
  app.post('/api/service-control/:id', { preHandler: requireAdmin }, async (req) => {
    const { id } = z.object({ id: z.string().regex(/^[a-z0-9-]{1,60}$/) }).parse(req.params);
    const b = z.object({ on: z.boolean(), confirm: z.string().max(60).optional() }).parse(req.body);
    req.log.info({ servico: id, on: b.on, user: req.user!.username }, 'controle de serviço');
    return control.set(id, b.on, req.user!.displayName || req.user!.username, b.confirm);
  });
}
