import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildApp } from './api.js';
import { openDb } from './db.js';
import { createProvider } from './summary/provider.js';

// Load the repo-root .env (server/src or server/dist -> ../../.env).
// Values already set in the shell win over the file.
const envPath = fileURLToPath(new URL('../../.env', import.meta.url));
if (existsSync(envPath)) process.loadEnvFile(envPath);

// API_PORT, not PORT: tools and hosts often set PORT for the web app (e.g. the preview runner sets
// PORT=5400), which would put the API on the web port. vite.config.ts proxies to API_PORT too.
const port = Number(process.env.API_PORT ?? 5401);
const host = process.env.HOST ?? '127.0.0.1';

// LLM_MODE=fake (default) or live. Live mode refuses to start without a real ANTHROPIC_API_KEY.
let llm;
try {
  llm = createProvider(process.env);
} catch (err) {
  console.error(`Not starting: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}

const db = openDb();
const app = buildApp({ db, llm }, { logger: true });
app.log.info({ mode: llm.mode, model: llm.model, effort: llm.effort }, 'AI summary provider');
app.addHook('onClose', async () => db.close());

try {
  await app.listen({ port, host });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
