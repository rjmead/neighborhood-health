/**
 * Manual check of the on-demand sources against the live APIs (results are cached in the DB).
 *   npm run try:npi 48104
 *   npm run try:resp 48104
 *   add --fresh to bypass the cache
 */
import { loadSources } from '../config.js';
import { openDb } from '../db.js';
import { Cache } from '../sources/cache.js';
import { getProviderCounts } from '../sources/npi.js';
import { getRespiratoryActivity } from '../sources/respiratory.js';

const [kind, zip] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const fresh = process.argv.includes('--fresh');
if (!['npi', 'resp'].includes(kind ?? '') || !/^\d{5}$/.test(zip ?? '')) {
  console.error('usage: try-source <npi|resp> <5-digit ZIP> [--fresh]');
  process.exit(2);
}

const db = openDb();
const cache = new Cache(db);
const sources = loadSources();
if (fresh) db.prepare('DELETE FROM cache WHERE key = ? OR key LIKE ?').run(`npi:v2:${zip}`, 'resp:v1:%');

const t0 = Date.now();
if (kind === 'npi') {
  const r = await getProviderCounts(zip!, { sources, cache });
  console.log(`NPI providers practicing in ${zip} (${r.fromCache ? 'cached' : `${r.value.requests} requests`}, ${Date.now() - t0} ms)`);
  console.table(
    r.value.groups.map((g) => ({
      group: g.label,
      total: g.capped ? `${g.total}+` : g.total,
      individuals: g.individuals,
      organizations: g.organizations,
    })),
  );
} else {
  const z = db.prepare('SELECT state, county_fips, county_name FROM zcta WHERE zcta = ?').get(zip) as
    | { state: string; county_fips: string; county_name: string }
    | undefined;
  if (!z) {
    console.error(`${zip} is not a ZCTA in the DB (run npm run ingest first, or it's a PO-box/unique ZIP).`);
    process.exit(1);
  }
  const r = await getRespiratoryActivity(z.county_fips, { sources, cache });
  const v = r.value;
  console.log(`${zip} -> ${z.county_name}, ${z.state} (${z.county_fips}) (${r.fromCache ? 'cached' : 'fetched'}, ${Date.now() - t0} ms)`);
  if (!v) {
    console.log('No CDC respiratory data for this county or state.');
  } else {
    console.log(`Week ending ${v.weekEnd}${v.hsa ? ` | HSA: ${v.hsa}` : ''}`);
    console.table(
      Object.entries(v.illnesses).map(([illness, a]) => ({
        illness,
        level: a.level,
        trend: a.trend,
        scope: a.scope,
        us: v.us ? `${v.us[illness as 'flu'].level} / ${v.us[illness as 'flu'].trend}` : '',
      })),
    );
  }
}
db.close();
