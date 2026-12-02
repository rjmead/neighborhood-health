/**
 * CLI: periodic maintenance.
 *   npm run refresh              # check for a newer PLACES release, re-download the pinned release(s),
 *                                # re-ingest, and delete expired cache entries
 *   npm run refresh -- --check   # only report (catalog check + cache status); changes nothing
 *
 * A newer PLACES release is reported, never switched to: that is an edit of config/sources.json.
 */
import { loadSources } from '../config.js';
import { openDb } from '../db.js';
import { fetchJson } from '../http.js';
import { defaultDbPath } from '../paths.js';
import { Cache } from '../sources/cache.js';
import { ingestFromSources, printIngestReport } from './pipeline.js';
import { catalogUrl, checkReleases, describeCheck, parseCatalog } from './releases.js';

const checkOnly = process.argv.includes('--check');
const sources = loadSources();
const db = openDb(defaultDbPath);

const lastIngest = db.prepare('SELECT finished_at FROM ingest_run ORDER BY id DESC LIMIT 1').get() as { finished_at: string } | undefined;

console.log('1. CDC catalog check');
try {
  const body = await fetchJson<unknown>(catalogUrl(new URL(sources.places.baseUrl).hostname), {
    userAgent: sources.userAgent,
    timeoutMs: sources.requestTimeoutMs,
    retries: 1,
  });
  const check = checkReleases(parseCatalog(body), sources.places);
  for (const line of describeCheck(check, lastIngest?.finished_at ?? null)) console.log(`   ${line}`);
  if (sources.places.fallback) console.log(`   Fallback release: ${sources.places.fallback.release} (${sources.places.fallback.datasetId})`);
} catch (err) {
  console.warn(`   warning: catalog check failed (${err instanceof Error ? err.message : String(err)}); continuing.`);
}

const cache = new Cache(db);
const now = Date.now();
const counts = db
  .prepare('SELECT COUNT(*) AS total, COALESCE(SUM(fetched_at + ttl_seconds * 1000 <= ?), 0) AS expired FROM cache')
  .get(now) as { total: number; expired: number };

if (checkOnly) {
  console.log(`2. Cache: ${counts.total} entries, ${counts.expired} expired (not removed: --check).`);
  console.log(`   Last ingest: ${lastIngest?.finished_at ?? 'never (run `npm run ingest`)'}`);
  console.log('--check: nothing changed.');
} else {
  console.log('2. Re-downloading the pinned PLACES release(s) and re-ingesting');
  const result = await ingestFromSources(db, { refresh: true, log: (m) => console.log(`   ${m}`) });
  printIngestReport(db, result);
  console.log(`3. Cache: removed ${cache.prune()} expired of ${counts.total} entries.`);
  console.log(`DB: ${defaultDbPath}`);
}
db.close();
