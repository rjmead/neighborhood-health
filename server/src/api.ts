import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';

/** Builds the Fastify app with all routes registered. Does not start listening. */
export function buildApp(opts: FastifyServerOptions = {}): FastifyInstance {
  const app = Fastify(opts);

  app.get('/api/health', async () => ({ ok: true }));

  return app;
}
