import { createReadStream } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth, requireAdmin } from '../../middleware/auth';
import { AppError, notFound } from '../../lib/errors';

const folders = z.array(z.object({ path: z.string().trim().min(1).max(300), label: z.string().max(40).default(''), photos: z.boolean().default(false) })).max(20);

/** Pastas liberadas (Ajustes › Servidor e fotos), fotos encontradas pela Luna e a saúde do servidor. */
export async function filesRoutes(app: FastifyInstance) {
  const { files, serverInfo } = app.services;
  app.get('/api/files/folders', { preHandler: requireAuth }, async () => ({ folders: files.folders(), photos: files.photoCount() }));
  app.put('/api/files/folders', { preHandler: requireAdmin }, async (req) => {
    try {
      return { folders: files.saveFolders(folders.parse((req.body as { folders?: unknown })?.folders ?? [])), photos: files.photoCount() };
    } catch (e) {
      if (e instanceof z.ZodError) throw e;
      throw new AppError(400, (e as Error).message, 'folder_invalid');
    }
  });
  app.get('/api/files/photo/:id', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = z.object({ id: z.string().regex(/^[0-9a-f]{16}$/) }).parse(req.params);
    const { size } = z.object({ size: z.enum(['thumb', 'full']).default('thumb') }).parse(req.query);
    const img = await files.image(id, size);
    if (!img) throw notFound('Foto indisponível.');
    return reply.header('content-type', img.type).header('cache-control', 'private, max-age=86400').send(createReadStream(img.path));
  });
  app.get('/api/files/browse', { preHandler: requireAdmin }, async (req) => {
    const { path } = z.object({ path: z.string().max(300).default('/DATA') }).parse(req.query);
    try {
      return await files.browse(path);
    } catch (e) {
      throw new AppError(400, (e as Error).message, 'folder_invalid');
    }
  });
  app.get('/api/server/status', { preHandler: requireAuth }, async () => serverInfo.status());
}
