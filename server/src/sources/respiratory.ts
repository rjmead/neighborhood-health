import type { SourcesConfig } from '../config.js';
import { fetchJson, type FetchOptions } from '../http.js';
import type { Cache } from './cache.js';
import type { Activity, Illness, IllnessActivity } from '../snapshot/types.js';

export type { Activity, Illness, IllnessActivity };

/**
 * CDC NSSP "ED Visit Trajectories by State and Sub State Regions" (data.cdc.gov rdmq-nq56).
 * One row per county (trend_source "HSA": the county's Health Service Area), per state
 * (fips = state FIPS + "000", trend_source "State") and for the US (fips "0"), each week.
 * Decision: .claude/03-respiratory-data-decision.md
 */
export interface NsspRow {
  week_end?: string;
  geography?: string;
  county?: string;
  fips?: string;
  trend_source?: string;
  hsa?: string;
  ed_trends_influenza?: string;
  ed_trends_covid?: string;
  ed_trends_rsv?: string;
  ed_flu_level?: string;
  ed_covid_level?: string;
  ed_rsv_level?: string;
}

export const ILLNESSES = ['flu', 'covid', 'rsv'] as const satisfies readonly Illness[];

const COLUMNS: Record<Illness, { level: keyof NsspRow; trend: keyof NsspRow }> = {
  flu: { level: 'ed_flu_level', trend: 'ed_trends_influenza' },
  covid: { level: 'ed_covid_level', trend: 'ed_trends_covid' },
  rsv: { level: 'ed_rsv_level', trend: 'ed_trends_rsv' },
};

/** Levels that mean "no usable county value": fall back to the state. */
const UNUSABLE = new Set(['', 'Data Unavailable', 'Limited Data']);

export interface RespiratoryActivity {
  /** Week the data describes (week ending, YYYY-MM-DD). */
  weekEnd: string;
  countyFips: string;
  stateFips: string;
  /** Health Service Area name for the county row, when CDC has one. */
  hsa: string | null;
  illnesses: Record<Illness, IllnessActivity>;
  us: Record<Illness, Activity> | null;
}

function activity(row: NsspRow | undefined, illness: Illness): Activity {
  const c = COLUMNS[illness];
  return {
    level: (row?.[c.level] ?? '').trim() || 'Data Unavailable',
    trend: (row?.[c.trend] ?? '').trim() || 'Data Unavailable',
  };
}

/**
 * `fips` is a number column in rdmq-nq56, so CDC returns it without leading zeros: Alaska's state
 * row is "2000" and Yukon-Koyukuk is "2290", not "02000"/"02290". Pad back to 5 digits ("0" = US).
 */
export function normalizeFips(fips: string | undefined): string {
  const f = (fips ?? '').trim();
  return f === '0' || f === '' ? f : f.padStart(5, '0');
}

/**
 * Pure step: picks the latest week among the rows, then per illness uses the county value when
 * usable, otherwise the state value. Returns null when no rows exist for the state at all.
 */
export function summarizeRespiratory(rows: readonly NsspRow[], countyFips: string): RespiratoryActivity | null {
  const stateFips = `${countyFips.slice(0, 2)}000`;
  const weekEnd = rows.reduce((max, r) => ((r.week_end ?? '') > max ? (r.week_end ?? '') : max), '');
  if (!weekEnd) return null;
  const week = rows.filter((r) => r.week_end === weekEnd);
  const county = week.find((r) => normalizeFips(r.fips) === countyFips);
  const state = week.find((r) => normalizeFips(r.fips) === stateFips);
  const us = week.find((r) => normalizeFips(r.fips) === '0');
  if (!county && !state) return null;

  const illnesses = Object.fromEntries(
    ILLNESSES.map((i) => {
      const c = activity(county, i);
      return [i, county && !UNUSABLE.has(c.level) ? { ...c, scope: 'county' } : { ...activity(state, i), scope: 'state' }];
    }),
  ) as Record<Illness, IllnessActivity>;

  return {
    weekEnd: weekEnd.slice(0, 10),
    countyFips,
    stateFips,
    hsa: county?.hsa?.trim() || null,
    illnesses,
    us: us ? (Object.fromEntries(ILLNESSES.map((i) => [i, activity(us, i)])) as Record<Illness, Activity>) : null,
  };
}

export function respiratoryUrl(baseUrl: string, datasetId: string, countyFips: string): string {
  const stateFips = `${countyFips.slice(0, 2)}000`;
  const params = new URLSearchParams({
    $where: `fips in('${countyFips}','${stateFips}','0')`,
    $order: 'week_end DESC',
    // 3 rows per week; a few weeks of slack in case one row is published late.
    $limit: '12',
  });
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  return `${base}${datasetId}.json?${params}`;
}

export interface RespiratoryDeps {
  sources: SourcesConfig;
  cache?: Cache;
  fetchJson?: <T>(url: string, opts: FetchOptions) => Promise<T>;
}

/** Latest flu/COVID/RSV activity for a county (5-digit FIPS), with state fallback. Cached. */
export async function getRespiratoryActivity(countyFips: string, deps: RespiratoryDeps) {
  if (!/^\d{5}$/.test(countyFips)) throw new Error(`Invalid county FIPS: ${countyFips}`);
  const cfg = deps.sources.respiratory;
  const fetch = deps.fetchJson ?? fetchJson;
  const run = async () => {
    const rows = await fetch<NsspRow[]>(respiratoryUrl(cfg.baseUrl, cfg.datasetId, countyFips), {
      userAgent: deps.sources.userAgent,
      timeoutMs: deps.sources.requestTimeoutMs,
      retries: 1,
    });
    return summarizeRespiratory(rows, countyFips);
  };
  if (!deps.cache) return { value: await run(), fetchedAt: new Date(), fromCache: false };
  // v2: v1 entries for states with a leading-zero FIPS (AL, AK, AZ, AR, CA, CO, CT) were wrongly null.
  return deps.cache.getOrFetch(`resp:v2:${countyFips}`, cfg.cacheTtlSeconds, run);
}
