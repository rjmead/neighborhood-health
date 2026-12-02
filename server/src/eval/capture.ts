/**
 * Captures the facts JSON for every eval ZIP into server/test/fixtures/eval/<zip>.json, using the
 * real DB (data/health.db) and the live public NPI / CDC NSSP sources (through the normal cache,
 * sequentially). Run once: `npm run eval:capture -w server`. The eval then runs offline.
 * No LLM is involved.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadMeasures, loadSources } from '../config.js';
import { openDb } from '../db.js';
import { buildSnapshot } from '../snapshot/build.js';
import { Cache } from '../sources/cache.js';
import type { EvalFixture } from './fixture.js';
import { EVAL_ZIPS } from './zips.js';

const outDir = fileURLToPath(new URL('../../test/fixtures/eval/', import.meta.url));
mkdirSync(outDir, { recursive: true });

const db = openDb();
const sources = loadSources();
const measures = loadMeasures();
const cache = new Cache(db);
const only = process.argv.slice(2).filter((a) => /^\d{5}$/.test(a));

for (const { zip } of EVAL_ZIPS) {
  if (only.length && !only.includes(zip)) continue;
  const r = await buildSnapshot(zip, { db, sources, measures, cache });
  const capturedAt = new Date().toISOString();
  let fixture: EvalFixture;
  if (r.status === 'ok') {
    const { summary: _template, ...facts } = r.facts;
    fixture = { zip, capturedAt, status: 'ok', facts };
  } else if (r.status === 'no_zcta') {
    fixture = { zip, capturedAt, status: 'no_zcta', message: r.message };
  } else {
    throw new Error(`${zip}: ${r.message}`);
  }
  writeFileSync(path.join(outDir, `${zip}.json`), `${JSON.stringify(fixture, null, 2)}\n`);
  const f = fixture.status === 'ok' ? fixture.facts : null;
  console.log(
    `${zip}  ${fixture.status}` +
      (f ? `  ${f.place.state}  measures=${f.measuresStatus}  providers=${f.providers.status}  respiratory=${f.respiratory.status}  ageCaveat=${f.ageCaveat.on}` : ''),
  );
}
db.close();
