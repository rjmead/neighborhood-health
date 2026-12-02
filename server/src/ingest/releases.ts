/**
 * Detects PLACES ZCTA releases in the Socrata catalog (data.cdc.gov), so `npm run refresh` can
 * report a release newer than the pinned one. It never switches releases: that is a deliberate
 * edit of config/sources.json (places.datasetId/release, and usually the fallback).
 */

/** Socrata Discovery API: datasets on data.cdc.gov matching "PLACES ZCTA". */
export function catalogUrl(domain = 'data.cdc.gov'): string {
  const params = new URLSearchParams({ domains: domain, search_context: domain, q: 'PLACES ZCTA', only: 'dataset', limit: '100' });
  return `https://api.us.socrata.com/api/catalog/v1?${params}`;
}

export interface PlacesRelease {
  datasetId: string;
  name: string;
  /** Release year from the name, e.g. 2025 for "..., ZCTA Data, 2025 release". */
  release: number;
  /** When CDC last changed the data (Socrata `data_updated_at`), or null. */
  dataUpdatedAt: string | null;
}

/**
 * Matches the tabular ZCTA datasets, e.g. "PLACES: Local Data for Better Health, ZCTA Data, 2025 release"
 * and "... ZCTA Data 2024 release". Excludes the "ZCTA Data (GIS Friendly Format)" wide tables and
 * county/place/tract datasets.
 */
const ZCTA_RELEASE_RE = /^PLACES\b.*\bZCTA Data,?\s+(\d{4})\s+release\s*$/i;

export function parseRelease(name: string): number | null {
  const m = ZCTA_RELEASE_RE.exec(name.trim());
  return m ? Number(m[1]) : null;
}

interface CatalogBody {
  results?: { resource?: { id?: string; name?: string; data_updated_at?: string | null } }[];
}

/** PLACES ZCTA releases in a catalog response, newest first. Unknown shapes yield []. */
export function parseCatalog(body: unknown): PlacesRelease[] {
  const results = (body as CatalogBody | null)?.results;
  if (!Array.isArray(results)) return [];
  const out: PlacesRelease[] = [];
  for (const r of results) {
    const { id, name, data_updated_at } = r?.resource ?? {};
    if (typeof id !== 'string' || typeof name !== 'string') continue;
    const release = parseRelease(name);
    if (release === null) continue;
    out.push({ datasetId: id, name: name.trim(), release, dataUpdatedAt: data_updated_at ?? null });
  }
  return out.sort((a, b) => b.release - a.release || a.datasetId.localeCompare(b.datasetId));
}

export interface ReleaseCheck {
  pinned: { datasetId: string; release: number };
  /** The pinned dataset as listed in the catalog (null if CDC no longer lists it). */
  pinnedListing: PlacesRelease | null;
  latest: PlacesRelease | null;
  /** Releases newer than the pinned one, newest first. */
  newer: PlacesRelease[];
}

export function checkReleases(releases: readonly PlacesRelease[], pinned: { datasetId: string; release: string }): ReleaseCheck {
  const pinnedYear = Number(pinned.release);
  return {
    pinned: { datasetId: pinned.datasetId, release: pinnedYear },
    pinnedListing: releases.find((r) => r.datasetId === pinned.datasetId) ?? null,
    latest: releases[0] ?? null,
    newer: releases.filter((r) => r.release > pinnedYear),
  };
}

/** Human-readable lines for the CLI. */
export function describeCheck(c: ReleaseCheck, lastIngestAt: string | null): string[] {
  const lines = [`Pinned PLACES release: ${c.pinned.release} (${c.pinned.datasetId})`];
  if (!c.pinnedListing) {
    lines.push(`  warning: ${c.pinned.datasetId} is not in the data.cdc.gov catalog any more (moved or removed?).`);
  } else if (c.pinnedListing.dataUpdatedAt && lastIngestAt && c.pinnedListing.dataUpdatedAt > lastIngestAt) {
    lines.push(`  CDC updated this dataset on ${c.pinnedListing.dataUpdatedAt.slice(0, 10)}, after the last ingest (${lastIngestAt.slice(0, 10)}): run \`npm run refresh\`.`);
  } else if (c.pinnedListing.dataUpdatedAt) {
    lines.push(`  CDC data last updated ${c.pinnedListing.dataUpdatedAt.slice(0, 10)}${lastIngestAt ? `; last ingest ${lastIngestAt.slice(0, 10)}` : '; not ingested yet'}.`);
  }
  if (c.newer.length === 0) {
    lines.push(`No newer PLACES ZCTA release found (latest listed: ${c.latest ? `${c.latest.release}, ${c.latest.datasetId}` : 'none'}).`);
  } else {
    lines.push('NEWER PLACES ZCTA release(s) available (not switched automatically):');
    for (const r of c.newer) lines.push(`  ${r.release}: ${r.datasetId}  "${r.name}"`);
    lines.push(
      'To switch: edit config/sources.json -> places.datasetId / places.release / places.name, and review places.fallback ' +
        '(usually the previous primary release), then run `npm run refresh`. Re-check the state gaps (PA/KY, FOODINSECU) afterwards.',
    );
  }
  return lines;
}
