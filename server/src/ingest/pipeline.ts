/**
 * The full ingest: download (or reuse cached) crosswalk + PLACES pages, then load them into the
 * SQLite DB. Used by `npm run ingest` (run.ts) and `npm run refresh` (refresh.ts).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadMeasures, loadSources } from '../config.js';
import type { Db } from '../db.js';
import { fetchJson, fetchText } from '../http.js';
import { rawDir } from '../paths.js';
import { runIngest, type IngestSummary } from './ingest.js';
import { placesPageUrl, type PlacesRow } from './places.js';

export interface PipelineOptions {
  /** Delete the cached PLACES pages in data/raw/ and download them again. */
  refresh: boolean;
  log?: (msg: string) => void;
}

export interface PipelineResult {
  summary: IngestSummary;
  pages: number;
  fallbackPages: number;
}

export async function ingestFromSources(db: Db, opts: PipelineOptions): Promise<PipelineResult> {
  const log = opts.log ?? console.log;
  const sources = loadSources();
  const measureIds = loadMeasures().map((m) => m.measureid);
  const http = { userAgent: sources.userAgent, timeoutMs: Math.max(sources.requestTimeoutMs, 120_000), retries: 3 };

  async function loadCrosswalk(): Promise<string> {
    const file = path.join(rawDir, path.basename(new URL(sources.crosswalk.url).pathname));
    if (!existsSync(file)) {
      log(`Downloading crosswalk ${sources.crosswalk.url}`);
      mkdirSync(rawDir, { recursive: true });
      writeFileSync(file, await fetchText(sources.crosswalk.url, http));
    }
    return readFileSync(file, 'utf8');
  }

  async function loadPlacesPages(datasetId: string): Promise<PlacesRow[][]> {
    const { baseUrl, pageSize } = sources.places;
    log(`PLACES ${datasetId}`);
    const dir = path.join(rawDir, `places-${datasetId}`);
    if (opts.refresh && existsSync(dir)) rmSync(dir, { recursive: true });
    mkdirSync(dir, { recursive: true });

    // A completed download leaves a final short page; resume/reuse otherwise.
    const pages: PlacesRow[][] = [];
    for (let n = 0; ; n++) {
      const file = path.join(dir, `page-${String(n).padStart(4, '0')}.json`);
      let rows: PlacesRow[];
      if (existsSync(file)) {
        rows = JSON.parse(readFileSync(file, 'utf8')) as PlacesRow[];
        log(`page ${n}: ${rows.length} rows (cached)`);
      } else {
        const url = placesPageUrl({ baseUrl, datasetId, measureIds, limit: pageSize, offset: n * pageSize });
        const t0 = Date.now();
        rows = await fetchJson<PlacesRow[]>(url, http);
        writeFileSync(file, JSON.stringify(rows));
        log(`page ${n}: ${rows.length} rows (fetched in ${((Date.now() - t0) / 1000).toFixed(1)}s)`);
      }
      if (rows.length > 0) pages.push(rows);
      if (rows.length < pageSize) break;
    }
    const extra = readdirSync(dir).filter((f) => /^page-\d+\.json$/.test(f)).length - pages.length;
    if (extra > 1) log(`warning: ${dir} has ${extra} unused page files; use --refresh`);
    return pages;
  }

  const crosswalkText = await loadCrosswalk();
  const pages = await loadPlacesPages(sources.places.datasetId);
  const fb = sources.places.fallback;
  const fallbackPages = fb ? await loadPlacesPages(fb.datasetId) : [];

  const summary = runIngest(db, {
    crosswalkText,
    placesRows: pages.flat(),
    measureIds,
    datasetId: sources.places.datasetId,
    release: sources.places.release,
    fallback: fb ? { rows: fallbackPages.flat(), release: fb.release } : undefined,
  });
  return { summary, pages: pages.length, fallbackPages: fallbackPages.length };
}

/** Prints the ingest summary and the US averages. */
export function printIngestReport(db: Db, result: PipelineResult): void {
  const { summary, pages, fallbackPages } = result;
  const fb = loadSources().places.fallback;
  console.log('\nIngest summary');
  console.log(`  PLACES pages:            ${pages}`);
  console.log(`  PLACES rows read:        ${summary.placesRows}`);
  console.log(`  measure rows stored:     ${summary.measureRows}`);
  console.log(`  rows skipped (filter):   ${summary.skippedRows}`);
  console.log(`  crosswalk ZCTAs:         ${summary.zctas}`);
  console.log(`  ZCTAs with PLACES data:  ${summary.hasPlaces}`);
  console.log(`  multi-state ZCTAs:       ${summary.multiState}`);
  console.log(`  PLACES ZCTAs w/o state:  ${summary.unmatchedZctas.length}${summary.unmatchedZctas.length ? ` (${summary.unmatchedZctas.slice(0, 50).join(', ')})` : ''}`);
  console.log(`  aggregate rows:          ${summary.aggregates}`);
  if (fb) {
    console.log(`  fallback (${fb.release}) pages:   ${fallbackPages}`);
    console.log(`  fallback rows read:      ${summary.fallbackRows}`);
    console.log(`  gaps filled (rows):      ${summary.fallbackMeasureRows}`);
    console.log(`  fallback-only ZCTAs:     ${summary.fallbackOnlyZctas}`);
  }

  const usRows = db
    .prepare(`SELECT measure_id, value, year, min_year, zcta_count, weight_total FROM aggregate WHERE scope = 'us' ORDER BY measure_id`)
    .all() as { measure_id: string; value: number; year: number; min_year: number; zcta_count: number; weight_total: number }[];
  console.log('\nUS averages (weighted by adults 18+)');
  console.table(
    usRows.map((r) => ({
      measure: r.measure_id,
      value: Number(r.value.toFixed(2)),
      years: r.min_year === r.year ? String(r.year) : `${r.min_year}-${r.year}`,
      zctas: r.zcta_count,
      adults: r.weight_total,
    })),
  );
}
