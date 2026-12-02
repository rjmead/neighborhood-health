/**
 * Captures real API responses for a small set of test ZIPs into server/test/fixtures/,
 * so later phases can be built and tested offline.
 *
 *   npm run capture-fixtures                  # overwrites server/test/fixtures/ (snapshot tests may then need -u)
 *   npm run capture-fixtures -- --out <dir>   # writes somewhere else, e.g. to compare with the committed fixtures
 *
 * Sources: CDC PLACES (Socrata), NPI Registry, CDC NSSP respiratory trends, Census ZCTA->county crosswalk.
 * All public, no keys. Requests are sequential, with a timeout and a plain User-Agent.
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outIdx = process.argv.indexOf('--out');
const FIXTURES = outIdx > 0 && process.argv[outIdx + 1] ? path.resolve(process.argv[outIdx + 1]!) : path.join(ROOT, 'server', 'test', 'fixtures');
const RAW_DIR = path.join(ROOT, 'data', 'raw');

type Category = 'urban' | 'rural' | 'college-town' | 'cross-state' | 'no-zcta';

interface TestZip {
  zip: string;
  category: Category;
  place: string;
  /** Only for ZIPs with no ZCTA (the crosswalk can't tell us the state). USPS state. */
  uspsState?: string;
}

const TEST_ZIPS: TestZip[] = [
  { zip: '10025', category: 'urban', place: 'Upper West Side, Manhattan, New York, NY' },
  { zip: '59317', category: 'rural', place: 'Broadus, Powder River County, MT' },
  { zip: '48104', category: 'college-town', place: 'Ann Arbor, MI (University of Michigan)' },
  { zip: '42223', category: 'cross-state', place: 'Fort Campbell, KY/TN (Army post on the state line)' },
  { zip: '48106', category: 'no-zcta', place: 'Ann Arbor, MI (PO-box-only ZIP)', uspsState: 'MI' },
];

const FIPS_TO_STATE: Record<string, string> = {
  '01': 'AL', '02': 'AK', '04': 'AZ', '05': 'AR', '06': 'CA', '08': 'CO', '09': 'CT', '10': 'DE',
  '11': 'DC', '12': 'FL', '13': 'GA', '15': 'HI', '16': 'ID', '17': 'IL', '18': 'IN', '19': 'IA',
  '20': 'KS', '21': 'KY', '22': 'LA', '23': 'ME', '24': 'MD', '25': 'MA', '26': 'MI', '27': 'MN',
  '28': 'MS', '29': 'MO', '30': 'MT', '31': 'NE', '32': 'NV', '33': 'NH', '34': 'NJ', '35': 'NM',
  '36': 'NY', '37': 'NC', '38': 'ND', '39': 'OH', '40': 'OK', '41': 'OR', '42': 'PA', '44': 'RI',
  '45': 'SC', '46': 'SD', '47': 'TN', '48': 'TX', '49': 'UT', '50': 'VT', '51': 'VA', '53': 'WA',
  '54': 'WV', '55': 'WI', '56': 'WY', '72': 'PR',
};

interface SourcesConfig {
  userAgent: string;
  requestTimeoutMs: number;
  places: { baseUrl: string; datasetId: string };
  npi: { baseUrl: string; pageLimit: number };
  respiratory: { baseUrl: string; datasetId: string };
  crosswalk: { url: string };
}
interface MeasuresConfig {
  measures: { measureid: string }[];
}

const sources = JSON.parse(await readFile(path.join(ROOT, 'config', 'sources.json'), 'utf8')) as SourcesConfig;
const measuresCfg = JSON.parse(await readFile(path.join(ROOT, 'config', 'measures.json'), 'utf8')) as MeasuresConfig;
const MEASURE_IDS = measuresCfg.measures.map((m) => m.measureid);

// ---------------------------------------------------------------- polite fetch

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function politeFetch(url: string): Promise<Response> {
  await sleep(400); // sequential + a small gap between requests
  console.log(`  GET ${url}`);
  const res = await fetch(url, {
    headers: { 'User-Agent': sources.userAgent, Accept: 'application/json, text/plain, */*' },
    signal: AbortSignal.timeout(sources.requestTimeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res;
}

async function fetchJson<T = unknown>(url: string): Promise<T> {
  return (await (await politeFetch(url)).json()) as T;
}

async function writeJson(file: string, data: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

// ---------------------------------------------------------------- crosswalk

const CROSSWALK_COLUMNS = {
  zcta: 1, // GEOID_ZCTA5_20
  countyGeoid: 9, // GEOID_COUNTY_20
  countyName: 10, // NAMELSAD_COUNTY_20
  areaLandPart: 16, // AREALAND_PART
};

async function loadCrosswalk(): Promise<string> {
  const cached = path.join(RAW_DIR, 'tab20_zcta520_county20_natl.txt');
  if (existsSync(cached)) {
    console.log(`  using cached crosswalk ${path.relative(ROOT, cached)}`);
    return readFile(cached, 'utf8');
  }
  const text = await (await politeFetch(sources.crosswalk.url)).text();
  await mkdir(RAW_DIR, { recursive: true });
  await writeFile(cached, text, 'utf8');
  return text;
}

// ---------------------------------------------------------------- NPI trimming

/** Keep only the fields later phases need (type, name, status, addresses, taxonomies). */
function trimNpiResult(r: Record<string, unknown>): Record<string, unknown> {
  const basic = (r.basic ?? {}) as Record<string, unknown>;
  const keepBasic = [
    'first_name', 'last_name', 'credential', 'organization_name', 'status',
    'enumeration_date', 'last_updated', 'sole_proprietor',
  ];
  return {
    number: r.number,
    enumeration_type: r.enumeration_type,
    basic: Object.fromEntries(keepBasic.filter((k) => k in basic).map((k) => [k, basic[k]])),
    addresses: ((r.addresses ?? []) as Record<string, unknown>[]).map((a) => ({
      address_purpose: a.address_purpose,
      city: a.city,
      state: a.state,
      postal_code: a.postal_code,
      country_code: a.country_code,
    })),
    practiceLocations: ((r.practiceLocations ?? []) as Record<string, unknown>[]).map((a) => ({
      city: a.city,
      state: a.state,
      postal_code: a.postal_code,
    })),
    taxonomies: ((r.taxonomies ?? []) as Record<string, unknown>[]).map((t) => ({
      code: t.code,
      desc: t.desc,
      primary: t.primary,
      state: t.state,
    })),
  };
}

// ---------------------------------------------------------------- main

async function main(): Promise<void> {
  const fetchedAt = new Date().toISOString();
  await mkdir(FIXTURES, { recursive: true });
  const manifest: Record<string, unknown> = {
    fetchedAt,
    userAgent: sources.userAgent,
    measures: MEASURE_IDS,
    zips: [] as unknown[],
    respiratory: [] as unknown[],
  };
  const failures: string[] = [];

  // 1. Crosswalk: head + rows for the chosen ZIPs.
  console.log('Crosswalk');
  const crosswalk = await loadCrosswalk();
  const lines = crosswalk.split(/\r?\n/);
  const header = lines[0]!;
  await writeFile(path.join(FIXTURES, 'crosswalk-head.txt'), lines.slice(0, 200).join('\n') + '\n', 'utf8');
  const rowsByZip = new Map<string, string[]>();
  for (const line of lines.slice(1)) {
    const zcta = line.split('|')[CROSSWALK_COLUMNS.zcta];
    if (zcta && TEST_ZIPS.some((z) => z.zip === zcta)) {
      rowsByZip.set(zcta, [...(rowsByZip.get(zcta) ?? []), line]);
    }
  }
  const selectedRows = TEST_ZIPS.flatMap((z) => rowsByZip.get(z.zip) ?? []);
  await writeFile(path.join(FIXTURES, 'crosswalk-zips.txt'), [header, ...selectedRows].join('\n') + '\n', 'utf8');

  // 2. Per ZIP: PLACES + NPI, plus category verification.
  // Main county per ZIP (most land) for the respiratory fixtures, plus Philadelphia (42101),
  // a county CDC reports as "Data Unavailable" (tests the state fallback).
  const countiesNeeded = new Set<string>(['42101']);
  for (const tz of TEST_ZIPS) {
    console.log(`ZIP ${tz.zip} (${tz.category})`);
    const cwRows = (rowsByZip.get(tz.zip) ?? []).map((l) => l.split('|'));
    const counties = cwRows.map((c) => ({
      countyGeoid: c[CROSSWALK_COLUMNS.countyGeoid]!,
      county: c[CROSSWALK_COLUMNS.countyName]!,
      state: FIPS_TO_STATE[c[CROSSWALK_COLUMNS.countyGeoid]!.slice(0, 2)] ?? '??',
      areaLandPart: Number(c[CROSSWALK_COLUMNS.areaLandPart]),
    }));
    const crosswalkStates = [...new Set(counties.map((c) => c.state))];
    const states = crosswalkStates.length > 0 ? crosswalkStates : tz.uspsState ? [tz.uspsState] : [];
    const mainCounty = [...counties].sort((a, b) => b.areaLandPart - a.areaLandPart)[0];
    if (mainCounty) countiesNeeded.add(mainCounty.countyGeoid);

    // PLACES: the 10 configured measures for this ZCTA.
    const placesParams = new URLSearchParams({
      $where: `locationname='${tz.zip}' AND measureid in(${MEASURE_IDS.map((m) => `'${m}'`).join(',')})`,
      $order: 'measureid',
      $limit: '100',
    });
    const placesUrl = `${sources.places.baseUrl}${sources.places.datasetId}.json?${placesParams}`;
    const places = await fetchJson<Record<string, string>[]>(placesUrl);
    await writeJson(path.join(FIXTURES, 'places', `${tz.zip}.json`), places);

    // NPI: first page only (limit 200), trimmed.
    const npiUrl = `${sources.npi.baseUrl}&postal_code=${tz.zip}&limit=${sources.npi.pageLimit}`;
    const npiRaw = await fetchJson<{ result_count?: number; results?: Record<string, unknown>[]; Errors?: unknown }>(npiUrl);
    const npiResults = npiRaw.results ?? [];
    await writeJson(path.join(FIXTURES, 'npi', `${tz.zip}.json`), {
      _fixture: {
        url: npiUrl,
        fetchedAt,
        trimmed: 'Each result keeps only number, enumeration_type, selected basic fields, addresses (purpose/city/state/postal_code), practiceLocations, taxonomies (code/desc/primary/state). Dropped: identifiers, other_names, endpoints, street lines, phone/fax.',
      },
      result_count: npiRaw.result_count,
      ...(npiRaw.Errors ? { Errors: npiRaw.Errors } : {}),
      results: npiResults.map(trimNpiResult),
    });
    const locationMatches = npiResults.filter((r) =>
      ((r.addresses ?? []) as { address_purpose?: string; postal_code?: string }[]).some(
        (a) => a.address_purpose === 'LOCATION' && (a.postal_code ?? '').startsWith(tz.zip),
      ),
    ).length;

    // Verify the category against the data.
    const population = places[0]?.totalpopulation ? Number(places[0].totalpopulation) : null;
    const measuresFound = places.map((p) => p.measureid);
    const checks: Record<Category, () => string | null> = {
      urban: () => (population !== null && population >= 50_000 ? null : `expected population >= 50k, got ${population}`),
      rural: () => (population !== null && population < 5_000 ? null : `expected population < 5k, got ${population}`),
      'college-town': () => (places.length > 0 ? null : 'expected PLACES rows'),
      'cross-state': () => (crosswalkStates.length >= 2 ? null : `expected counties in >= 2 states, got ${crosswalkStates.join(',')}`),
      'no-zcta': () =>
        cwRows.length === 0 && places.length === 0 ? null : `expected 0 crosswalk + 0 PLACES rows, got ${cwRows.length} + ${places.length}`,
    };
    const problem = checks[tz.category]();
    if (problem) failures.push(`${tz.zip} (${tz.category}): ${problem}`);

    (manifest.zips as unknown[]).push({
      ...tz,
      verified: problem === null,
      problem,
      crosswalk: { rows: cwRows.length, states: crosswalkStates, counties },
      places: {
        rows: places.length,
        population,
        missingMeasures: MEASURE_IDS.filter((m) => !measuresFound.includes(m)),
        year: places[0]?.year ?? null,
      },
      npi: { resultCount: npiRaw.result_count ?? 0, withLocationAddressInZip: locationMatches },
      states,
      mainCounty: mainCounty?.countyGeoid ?? null,
    });
  }

  // 3. CDC NSSP respiratory trends: latest weeks for each county + its state + the US.
  for (const fips of [...countiesNeeded].sort()) {
    console.log(`NSSP respiratory ${fips}`);
    const stateFips = `${fips.slice(0, 2)}000`;
    const params = new URLSearchParams({
      $where: `fips in('${fips}','${stateFips}','0')`,
      $order: 'week_end DESC',
      $limit: '12',
    });
    const url = `${sources.respiratory.baseUrl}${sources.respiratory.datasetId}.json?${params}`;
    const rows = await fetchJson<Record<string, string>[]>(url);
    await writeJson(path.join(FIXTURES, 'respiratory', `${fips}.json`), { _fixture: { url, fetchedAt }, rows });
    const latest = rows[0]?.week_end ?? null;
    const county = rows.find((r) => r.fips === fips && r.week_end === latest);
    (manifest.respiratory as unknown[]).push({
      countyFips: fips,
      rows: rows.length,
      latestWeek: latest,
      countyFluLevel: county?.ed_flu_level ?? null,
    });
    if (!rows.some((r) => r.fips === stateFips)) failures.push(`NSSP ${fips}: no state row`);
  }

  manifest.failures = failures;
  await writeJson(path.join(FIXTURES, 'manifest.json'), manifest);

  if (failures.length) {
    console.error('\nVerification problems:\n  ' + failures.join('\n  '));
    process.exitCode = 1;
  } else {
    console.log(`\nDone. Fixtures in ${FIXTURES}`);
  }
}

await main();
