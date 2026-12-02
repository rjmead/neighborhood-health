import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildApp } from './api.js';
import { openDb } from './db.js';

// Load the repo-root .env (server/src or server/dist -> ../../.env).
// Values already set in the shell win over the file.
const envPath = fileURLToPath(new URL('../../.env', import.meta.url));
if (existsSync(envPath)) process.loadEnvFile(envPath);

// API_PORT, not PORT: tools and hosts often set PORT for the web app (e.g. the preview runner sets
// PORT=5400), which would put the API on the web port. vite.config.ts proxies to API_PORT too.
const port = Number(process.env.API_PORT ?? 5401);
const host = process.env.HOST ?? '127.0.0.1';

const db = openDb();
const app = buildApp({ db }, { logger: true });
app.addHook('onClose', async () => db.close());

try {
  await app.listen({ port, host });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
