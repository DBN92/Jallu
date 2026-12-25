import { createReadStream } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAdmin, requireAuth } from '../../middleware/auth';
import { notFound } from '../../lib/errors';

const id = z.object({ id: z.string().regex(/^[0-9a-f]{12}$/) });

/** Ajustes › Rostos: leitura das fotos, pessoas encontradas e os nomes que a pessoa deu. */
export async function facesRoutes(app: FastifyInstance) {
  const { faces } = app.services;
  app.get('/api/faces', { preHandler: requireAuth }, async () => faces.status());
  app.put('/api/faces/options', { preHandler: requireAdmin }, async (req) => faces.setOptions(z.object({ enabled: z.boolean().optional(), runNow: z.boolean().optional() }).parse(req.body ?? {})));
  app.get('/api/faces/people/:id', { preHandler: requireAuth }, async (req) => {
    const p = faces.person(id.parse(req.params).id);
    if (!p) throw notFound('Pessoa não encontrada.');
    return p;
  });
  app.put('/api/faces/people/:id', { preHandler: requireAdmin }, async (req) => {
    const body = z.object({ name: z.string().trim().max(40).nullable().optional(), hidden: z.boolean().optional() }).parse(req.body ?? {});
    const p = faces.updatePerson(id.parse(req.params).id, body);
    if (!p) throw notFound('Pessoa não encontrada.');
    return p;
  });
  app.post('/api/faces/faces/:id/reject', { preHandler: requireAdmin }, async (req) => {
    if (!faces.rejectFace(id.parse(req.params).id)) throw notFound('Rosto não encontrado.');
    return { ok: true };
  });
  app.get('/api/faces/faces/:id/crop', { preHandler: requireAuth }, async (req, reply) => {
    const path = await faces.crop(id.parse(req.params).id);
    if (!path) throw notFound('Rosto indisponível.');
    return reply.header('content-type', 'image/jpeg').header('cache-control', 'private, max-age=86400').send(createReadStream(path));
  });
}
