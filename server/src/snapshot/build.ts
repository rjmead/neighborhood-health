import type { MeasureConfig, SourcesConfig } from '../config.js';
import type { Db } from '../db.js';
import type { FetchOptions } from '../http.js';
import type { Cache, CacheHit } from '../sources/cache.js';
import { getProviderCounts, type ProviderCounts } from '../sources/npi.js';
import { getRespiratoryActivity, type RespiratoryActivity } from '../sources/respiratory.js';
import { templateSummary } from '../summary/template.js';
import { ageCaveat, flagMeasure, round1, stateAverageHiddenReason, type Flag } from './flags.js';
import type {
  Average,
  DataYears,
  MeasureFacts,
  ProvidersSection,
  RespiratorySection,
  SnapshotFacts,
  SnapshotResult,
  SourceRef,
  SummaryInput,
} from './types.js';

export interface SnapshotDeps {
  db: Db;
  sources: SourcesConfig;
  measures: MeasureConfig[];
  cache?: Cache;
  fetchJson?: <T>(url: string, opts: FetchOptions) => Promise<T>;
  /** Injectable for tests; default calls the NPI source. */
  getProviders?: (zip: string) => Promise<CacheHit<ProviderCounts>>;
  /** Injectable for tests; default calls the CDC NSSP source. */
  getRespiratory?: (countyFips: string) => Promise<CacheHit<RespiratoryActivity | null>>;
  now?: () => Date;
}

interface ZctaRow {
  zcta: string;
  state: string;
  state_fips: string;
  county_fips: string;
  county_name: string;
  land_share: number;
  multi_state: number;
  has_places: number;
  population: number | null;
  pop18plus: number | null;
}

interface ValueRow {
  measure_id: string;
  value: number | null;
  ci_low: number | null;
  ci_high: number | null;
  year: number | null;
  release: string;
}

interface AggregateRow {
  scope: 'state' | 'us';
  measure_id: string;
  value: number;
  year: number | null;
  min_year: number | null;
  zcta_count: number;
}

const ZIP_RE = /^\d{5}$/;

const NO_ZCTA_MESSAGE =
  'This ZIP code has no Census ZIP Code Tabulation Area (ZCTA), so there is no neighborhood health data for it. ' +
  'This is normal for PO-box-only and single-building ZIPs (e.g. 48106 in Ann Arbor), and it also happens when the ZIP does not exist. ' +
  'Try the ZIP code of the street address instead.';

const PROVIDERS_NOTE =
  'Registered providers with a practice address in this ZIP (NPI Registry). These are registrations, not capacity: ' +
  'some providers register an address they rarely practice at, and one person or organization can appear in several places. ' +
  '"capped" means the count is a lower bound ("N+").';

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function yearsLabel(min: number | null, max: number | null): string {
  if (min === null && max === null) return 'unknown';
  if (min === null || max === null || min === max) return String(max ?? min);
  return `${min}–${max}`;
}

function toAverage(a: AggregateRow | undefined): Average | null {
  if (!a) return null;
  return { value: round1(a.value), years: yearsLabel(a.min_year, a.year), zctaCount: a.zcta_count };
}

/** Validates the ZIP and looks it up. Pure DB work; no network. */
export function lookupZcta(db: Db, rawZip: string): { status: 'ok'; row: ZctaRow } | Exclude<SnapshotResult, { status: 'ok' }> {
  const zip = rawZip.trim();
  if (!ZIP_RE.test(zip)) {
    return { status: 'invalid', message: 'Enter a 5-digit US ZIP code, e.g. 48104.' };
  }
  const row = db.prepare('SELECT * FROM zcta WHERE zcta = ?').get(zip) as ZctaRow | undefined;
  if (!row) return { status: 'no_zcta', zip, message: NO_ZCTA_MESSAGE };
  return { status: 'ok', row };
}

/** Measures section: ZIP values, state/US averages, small-state rule and flags. Pure DB work. */
export function buildMeasures(db: Db, row: ZctaRow, measures: MeasureConfig[], sources: SourcesConfig): MeasureFacts[] {
  const flagsCfg = sources.flags;
  const values = new Map(
    (db
      .prepare('SELECT measure_id, value, ci_low, ci_high, year, release FROM measure_value WHERE zcta = ?')
      .all(row.zcta) as ValueRow[]).map((v) => [v.measure_id, v]),
  );
  const aggs = db
    .prepare(
      `SELECT scope, measure_id, value, year, min_year, zcta_count FROM aggregate
       WHERE (scope = 'state' AND scope_id = ?) OR scope = 'us'`,
    )
    .all(row.state) as AggregateRow[];
  const stateAgg = new Map(aggs.filter((a) => a.scope === 'state').map((a) => [a.measure_id, a]));
  const usAgg = new Map(aggs.filter((a) => a.scope === 'us').map((a) => [a.measure_id, a]));
  const stateZctasWithData = (
    db.prepare('SELECT COUNT(*) AS n FROM zcta WHERE state = ? AND has_places = 1').get(row.state) as { n: number }
  ).n;

  return measures.map((m): MeasureFacts => {
    const v = values.get(m.measureid);
    const zip = v && v.value !== null
      ? { value: v.value, ciLow: v.ci_low, ciHigh: v.ci_high, year: v.year, release: v.release }
      : null;

    const sa = stateAgg.get(m.measureid);
    const hiddenReason = sa ? stateAverageHiddenReason(sa.zcta_count, stateZctasWithData, flagsCfg) : null;
    const state = hiddenReason ? null : toAverage(sa);
    const stateNote = !sa ? 'No state average: CDC PLACES has no values for this measure in this state.' : hiddenReason;
    const us = toAverage(usAgg.get(m.measureid));

    const comparison = state ? { to: 'state' as const, avg: state } : us ? { to: 'us' as const, avg: us } : null;
    const flag = zip && comparison
      ? flagMeasure({ value: zip.value, ciLow: zip.ciLow, ciHigh: zip.ciHigh, average: comparison.avg.value }, flagsCfg.thresholdPercentagePoints)
      : null;

    return {
      id: m.measureid,
      label: m.label,
      group: m.group,
      higherMeans: m.higherMeans,
      unit: '%',
      zip,
      state,
      stateNote,
      us,
      comparedTo: zip && comparison ? comparison.to : null,
      difference: zip && comparison ? round1(zip.value - comparison.avg.value) : null,
      flag,
    };
  });
}

function dataYears(measures: MeasureFacts[], sources: SourcesConfig): DataYears {
  const present = measures.flatMap((m) => (m.zip ? [m.zip] : []));
  const zipYears = [...new Set(present.flatMap((z) => (z.year === null ? [] : [z.year])))].sort((a, b) => a - b);
  const zipReleases = [...new Set(present.map((z) => z.release))].sort().reverse();
  const primary = sources.places.release;
  const usesFallback = zipReleases.some((r) => r !== primary);
  let note: string | null = null;
  if (usesFallback) {
    note =
      `Some or all values for this ZIP come from the older PLACES ${zipReleases.filter((r) => r !== primary).join(', ')} release ` +
      `because the ${primary} release has no value for them (e.g. Pennsylvania and Kentucky). Check each measure's year.`;
  } else if (zipYears.length > 1) {
    note = 'The measures for this ZIP come from different survey years; check each measure\'s year.';
  }
  return { zipYears, zipReleases, mixedReleases: zipReleases.length > 1, note };
}

function providersSection(r: PromiseSettledResult<CacheHit<ProviderCounts>>): ProvidersSection {
  if (r.status === 'rejected') return { status: 'unavailable', error: `NPI Registry request failed: ${errorMessage(r.reason)}` };
  const v = r.value.value;
  return {
    status: 'ok',
    fetchedAt: new Date(r.value.fetchedAt).toISOString(),
    groups: v.groups.map((g) => ({
      id: g.id,
      label: g.label,
      total: g.total,
      individuals: g.individuals,
      organizations: g.organizations,
      capped: g.capped,
    })),
    totalInGroups: v.totalInGroups,
    note: PROVIDERS_NOTE,
  };
}

function respiratorySection(
  r: PromiseSettledResult<CacheHit<RespiratoryActivity | null>>,
  row: ZctaRow,
): RespiratorySection {
  if (r.status === 'rejected') return { status: 'unavailable', error: `CDC respiratory data request failed: ${errorMessage(r.reason)}` };
  const v = r.value.value;
  if (!v) return { status: 'unavailable', error: `CDC has no respiratory activity data for ${row.county_name} or ${row.state}.` };
  const scopes = Object.values(v.illnesses).map((i) => i.scope);
  const allCounty = scopes.every((s) => s === 'county');
  const allState = scopes.every((s) => s === 'state');
  const note = allCounty
    ? `County-level data for ${row.county_name} (CDC Health Service Area${v.hsa ? `: ${v.hsa}` : ''}).`
    : allState
      ? `County data unavailable for ${row.county_name}; showing ${row.state} statewide activity.`
      : `County data is unavailable for some illnesses in ${row.county_name}; those show ${row.state} statewide activity (see each illness's scope).`;
  return {
    status: 'ok',
    weekEnd: v.weekEnd,
    fetchedAt: new Date(r.value.fetchedAt).toISOString(),
    county: row.county_name,
    hsa: allState ? null : v.hsa,
    illnesses: v.illnesses,
    us: v.us,
    note: `${note} CDC's levels and trends are labels based on emergency department visits, not case counts.`,
  };
}

function socrataUrl(baseUrl: string, datasetId: string): string {
  return `${new URL(baseUrl).origin}/d/${datasetId}`;
}

function sourceRefs(
  sources: SourcesConfig,
  measures: MeasureFacts[],
  providers: ProvidersSection,
  respiratory: RespiratorySection,
): SourceRef[] {
  const p = sources.places;
  const refs: SourceRef[] = [];
  const present = measures.flatMap((m) => (m.zip ? [m.zip] : []));
  const releases = [...new Set(present.map((z) => z.release))].sort().reverse();
  for (const release of releases.length ? releases : [p.release]) {
    const isPrimary = release === p.release;
    const fb = p.fallback?.release === release ? p.fallback : undefined;
    const ys = [...new Set(present.filter((z) => z.release === release && z.year !== null).map((z) => z.year as number))].sort((a, b) => a - b);
    refs.push({
      name: isPrimary ? p.name : (fb?.name ?? `CDC PLACES: ZCTA Data, ${release} release`),
      url: socrataUrl(p.baseUrl, isPrimary ? p.datasetId : (fb?.datasetId ?? p.datasetId)),
      period: ys.length ? `${ys.join(', ')} survey data (${release} release)` : `${release} release`,
    });
  }
  refs.push({ name: sources.crosswalk.name, url: sources.crosswalk.url, period: '2020 Census geography' });
  refs.push({
    name: sources.npi.name,
    url: 'https://npiregistry.cms.hhs.gov/',
    period: providers.status === 'ok' ? `fetched ${providers.fetchedAt.slice(0, 10)}` : 'unavailable',
  });
  refs.push({
    name: sources.respiratory.name,
    url: socrataUrl(sources.respiratory.baseUrl, sources.respiratory.datasetId),
    period: respiratory.status === 'ok' ? `week ending ${respiratory.weekEnd}` : 'unavailable',
  });
  return refs;
}

/**
 * Builds the facts JSON for a ZIP. DB queries are synchronous; NPI and respiratory data are
 * fetched in parallel, and a failure in either marks only that section 'unavailable'.
 */
export async function buildSnapshot(rawZip: string, deps: SnapshotDeps): Promise<SnapshotResult> {
  const found = lookupZcta(deps.db, rawZip);
  if (found.status !== 'ok') return found;
  const row = found.row;
  const now = deps.now ?? (() => new Date());

  const getProviders =
    deps.getProviders ?? ((zip: string) => getProviderCounts(zip, { sources: deps.sources, cache: deps.cache, fetchJson: deps.fetchJson }));
  const getRespiratory =
    deps.getRespiratory ??
    ((fips: string) => getRespiratoryActivity(fips, { sources: deps.sources, cache: deps.cache, fetchJson: deps.fetchJson }));

  // Start both network calls before the DB work so they overlap with it.
  const external = Promise.allSettled([
    (async () => getProviders(row.zcta))(),
    (async () => getRespiratory(row.county_fips))(),
  ]);

  const measures = buildMeasures(deps.db, row, deps.measures, deps.sources);
  const flags = new Map<string, Flag | null>(measures.map((m) => [m.id, m.flag]));
  const age = ageCaveat(flags, deps.sources.flags.ageCaveat);
  const years = dataYears(measures, deps.sources);
  const missing = measures.filter((m) => !m.zip).map((m) => m.label);
  const measuresStatus = row.has_places && missing.length < measures.length ? 'ok' : 'unavailable';
  const measuresNote =
    measuresStatus === 'unavailable'
      ? 'CDC PLACES has no health estimates for this ZCTA (this happens for Puerto Rico, the island areas and a few small ZCTAs). State and US averages are shown where available.'
      : missing.length
        ? `CDC PLACES has no value for: ${missing.join(', ')}.`
        : null;

  const [prov, resp] = await external;
  const providers = providersSection(prov);
  const respiratory = respiratorySection(resp, row);

  const multiState = row.multi_state === 1;
  const landShare = Math.round(row.land_share * 100) / 100;

  const base: SummaryInput = {
    schemaVersion: 1,
    zip: row.zcta,
    zcta: row.zcta,
    place: {
      state: row.state,
      stateFips: row.state_fips,
      county: row.county_name,
      countyFips: row.county_fips,
      multiState,
      landShareInState: landShare,
      note: multiState
        ? `This ZCTA crosses a state line; it is assigned to ${row.state}, which has ${Math.round(row.land_share * 100)}% of its land. State averages and the county are for ${row.state}.`
        : null,
    },
    population: { total: row.population, adults: row.pop18plus },
    dataYears: years,
    measuresStatus,
    measuresNote,
    measures,
    ageCaveat: age,
    flagRule: {
      thresholdPercentagePoints: deps.sources.flags.thresholdPercentagePoints,
      description:
        `"higher"/"lower" only when the ZIP's confidence interval excludes the compared average and the gap is at least ` +
        `${deps.sources.flags.thresholdPercentagePoints} percentage points; otherwise "similar". The state average is used unless it is hidden ` +
        '(built from too few ZCTAs), in which case the US average is used.',
    },
    providers,
    respiratory,
    caveats: [
      'PLACES values are modeled estimates (crude prevalence among adults, not age-adjusted) with confidence intervals, not counts.',
      'State and US averages are adult-population-weighted means of ZIP-level estimates, not CDC\'s official state or national rates.',
      'PLACES data lags: the 2025 release mostly reflects 2023 survey data.',
    ],
    sources: [],
    generatedAt: now().toISOString(),
  };
  base.sources = sourceRefs(deps.sources, measures, providers, respiratory);
  // The snapshot always carries the fast template summary. The AI summary (Phase 5) is served
  // separately by GET /api/snapshot/:zip/summary (src/summary/ai.ts), which falls back to it.
  const { generatedAt, ...rest } = base;
  const facts: SnapshotFacts = { ...rest, summary: templateSummary(base), generatedAt };
  return { status: 'ok', facts };
}
