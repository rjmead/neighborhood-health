import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { SourcesConfig } from '../config.js';
import { fetchJson, type FetchOptions } from '../http.js';
import { configDir } from '../paths.js';
import { mapLimit, type Cache } from './cache.js';

export interface ProviderGroupConfig {
  id: string;
  label: string;
  searchTerms: string[];
  codePrefixes: string[];
  /** Count only NPI-2 (organization) records, e.g. hospitals. */
  organizationsOnly?: boolean;
}

export function loadProviderGroups(): ProviderGroupConfig[] {
  const file = path.join(configDir, 'taxonomy-groups.json');
  return (JSON.parse(readFileSync(file, 'utf8')) as { groups: ProviderGroupConfig[] }).groups;
}

/** The NPI fields we use (the API returns many more). */
export interface NpiResult {
  number: string | number;
  enumeration_type?: string; // NPI-1 individual, NPI-2 organization
  basic?: { status?: string };
  addresses?: { address_purpose?: string; postal_code?: string }[];
  taxonomies?: { code?: string; desc?: string; primary?: boolean }[];
}

interface NpiResponse {
  result_count?: number;
  results?: NpiResult[];
  Errors?: { description?: string }[];
}

export interface ProviderGroupCount {
  id: string;
  label: string;
  total: number;
  individuals: number;
  organizations: number;
  /** True when a search for this group hit the API's result cap, so `total` is a lower bound. */
  capped: boolean;
}

export interface ProviderCounts {
  zip: string;
  groups: ProviderGroupCount[];
  /** Unique providers counted in any group (practice address in the ZIP). */
  totalInGroups: number;
  requests: number;
}

/** The provider's primary taxonomy code (the one flagged primary, else the first). */
export function primaryTaxonomy(r: NpiResult): string | undefined {
  const t = r.taxonomies ?? [];
  return (t.find((x) => x.primary) ?? t[0])?.code;
}

/** First group whose prefix matches the primary taxonomy code, in config order. */
export function classify(r: NpiResult, groups: readonly ProviderGroupConfig[]): string | undefined {
  const code = primaryTaxonomy(r);
  if (!code) return undefined;
  return groups.find((g) => g.codePrefixes.some((p) => code.startsWith(p)))?.id;
}

/** True when the provider's practice (LOCATION) address is in the ZIP. Mailing addresses don't count. */
export function practicesIn(r: NpiResult, zip: string): boolean {
  return (r.addresses ?? []).some((a) => a.address_purpose === 'LOCATION' && (a.postal_code ?? '').startsWith(zip));
}

/**
 * Pure counting step: dedupes by NPI number, keeps practice addresses in the ZIP, classifies by
 * primary taxonomy. `cappedGroups` comes from the search step.
 */
export function countProviders(
  zip: string,
  results: Iterable<NpiResult>,
  groups: readonly ProviderGroupConfig[],
  cappedGroups: ReadonlySet<string> = new Set(),
): Omit<ProviderCounts, 'requests'> {
  const seen = new Set<string>();
  const orgOnly = new Set(groups.filter((g) => g.organizationsOnly).map((g) => g.id));
  const counts = new Map(
    groups.map((g) => [g.id, { id: g.id, label: g.label, total: 0, individuals: 0, organizations: 0, capped: cappedGroups.has(g.id) }]),
  );
  let totalInGroups = 0;
  for (const r of results) {
    const npi = String(r.number);
    if (seen.has(npi)) continue;
    seen.add(npi);
    if (r.basic?.status === 'D' || !practicesIn(r, zip)) continue;
    const group = classify(r, groups);
    const c = group ? counts.get(group) : undefined;
    if (!c) continue;
    if (orgOnly.has(c.id) && r.enumeration_type !== 'NPI-2') continue;
    c.total++;
    if (r.enumeration_type === 'NPI-2') c.organizations++;
    else c.individuals++;
    totalInGroups++;
  }
  return { zip, groups: [...counts.values()], totalInGroups };
}

export interface NpiDeps {
  sources: SourcesConfig;
  groups?: ProviderGroupConfig[];
  cache?: Cache;
  /** Injectable for tests. */
  fetchJson?: <T>(url: string, opts: FetchOptions) => Promise<T>;
  concurrency?: number;
}

/** The API ignores `skip` above this, so one search returns at most MAX_SKIP + pageLimit rows. */
const MAX_SKIP = 1000;

/** Searches one taxonomy term in a ZIP, paging up to the API's cap. */
async function searchTerm(
  zip: string,
  term: string,
  deps: Required<Pick<NpiDeps, 'fetchJson'>> & { sources: SourcesConfig },
): Promise<{ results: NpiResult[]; capped: boolean; requests: number }> {
  const { baseUrl, pageLimit } = deps.sources.npi;
  const http = { userAgent: deps.sources.userAgent, timeoutMs: deps.sources.requestTimeoutMs, retries: 1 };
  const results: NpiResult[] = [];
  let requests = 0;
  for (let skip = 0; skip <= MAX_SKIP; skip += pageLimit) {
    const params = new URLSearchParams({ postal_code: zip, taxonomy_description: term, limit: String(pageLimit), skip: String(skip) });
    const body = await deps.fetchJson<NpiResponse>(`${baseUrl}&${params}`, http);
    requests++;
    // "No taxonomy codes found with entered description" etc. means no matches, not a failure.
    const page = body.results ?? [];
    results.push(...page);
    if (page.length < pageLimit) return { results, capped: false, requests };
  }
  return { results, capped: true, requests };
}

/** Provider counts by group for a ZIP, cached for `npi.cacheTtlSeconds`. */
export async function getProviderCounts(zip: string, deps: NpiDeps) {
  // Bump the key version when the grouping rules change, so old cached counts aren't reused.
  const groups = deps.groups ?? loadProviderGroups();
  const fetch = deps.fetchJson ?? fetchJson;
  const run = async (): Promise<ProviderCounts> => {
    const jobs = groups.flatMap((g) => g.searchTerms.map((term) => ({ group: g.id, term })));
    const found = await mapLimit(jobs, deps.concurrency ?? 4, (j) => searchTerm(zip, j.term, { fetchJson: fetch, sources: deps.sources }));
    const capped = new Set(jobs.filter((_, i) => found[i]!.capped).map((j) => j.group));
    const counts = countProviders(zip, found.flatMap((f) => f.results), groups, capped);
    return { ...counts, requests: found.reduce((n, f) => n + f.requests, 0) };
  };
  if (!deps.cache) return { value: await run(), fetchedAt: new Date(), fromCache: false };
  return deps.cache.getOrFetch(`npi:v2:${zip}`, deps.sources.npi.cacheTtlSeconds, run);
}
