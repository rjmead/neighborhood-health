/**
 * Vercel Function: serves every /api/* route with the Fastify app from server/.
 * Local dev doesn't use this file (see server/src/index.ts).
 *
 * The build command runs the ingest, and vercel.json ships data/health.db with the function.
 * The deployed files are read-only but the app writes its cache and LLM call log to SQLite, so each
 * new instance works on its own copy in /tmp. That copy is lost when the instance is recycled.
 */
import { copyFileSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildApp } from '../server/dist/api.js';
import { openDb } from '../server/dist/db.js';
import { defaultDbPath } from '../server/dist/paths.js';
import { createProvider } from '../server/dist/summary/provider.js';

async function start() {
  const file = path.join(tmpdir(), 'health.db');
  // Copy then rename, so a half-written copy is never opened. Fails if the build shipped no DB.
  copyFileSync(defaultDbPath, `${file}.tmp`);
  renameSync(`${file}.tmp`, file);
  const app = buildApp({ db: openDb(file), llm: createProvider(process.env) }, { logger: true });
  await app.ready();
  return app;
}

let starting;

/** vercel.json rewrites /api/<path> to /api/index?__path=<path>; put the original URL back. */
function restoreUrl(url) {
  const parsed = new URL(url, 'http://localhost');
  const rest = parsed.searchParams.get('__path');
  if (rest === null) return url;
  parsed.searchParams.delete('__path');
  parsed.searchParams.delete('path'); // Vercel adds the rewrite's named parameter too
  const query = parsed.searchParams.toString();
  return `/api/${rest.split('/').map(encodeURIComponent).join('/')}${query ? `?${query}` : ''}`;
}

export default async function handler(req, res) {
  starting ??= start();
  let app;
  try {
    app = await starting;
  } catch (err) {
    starting = undefined; // try again on the next request
    console.error(err);
    res.statusCode = 500;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ status: 'error', message: 'The server could not start.' }));
    return;
  }
  req.url = restoreUrl(req.url);
  app.server.emit('request', req, res);
}
