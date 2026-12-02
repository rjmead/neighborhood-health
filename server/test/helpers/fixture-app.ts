import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadMeasures } from '../../src/config.js';
import { openDb, type Db } from '../../src/db.js';
import { runIngest } from '../../src/ingest/ingest.js';
import type { PlacesRow } from '../../src/ingest/places.js';

export const fixtures = fileURLToPath(new URL('../fixtures/', import.meta.url));
export const FIXTURE_ZIPS = ['10025', '59317', '48104', '42223', '48106'] as const;

/** A Puerto Rico ZCTA added to the fixture crosswalk: in the crosswalk, but no PLACES rows. */
export const NO_PLACES_ZCTA = '00601';
const PR_ROW = `1|${NO_PLACES_ZCTA}|||||||1|72001|Adjuntas Municipio||||||100|0`;

/** In-memory DB built with the real ingest from the Phase 0 fixtures (+ one PR ZCTA without PLACES data). */
export function fixtureDb(): Db {
  const db = openDb(':memory:');
  const crosswalkText = `${readFileSync(path.join(fixtures, 'crosswalk-zips.txt'), 'utf8').trimEnd()}\n${PR_ROW}\n`;
  const placesRows = FIXTURE_ZIPS.flatMap(
    (zip) => JSON.parse(readFileSync(path.join(fixtures, 'places', `${zip}.json`), 'utf8')) as PlacesRow[],
  );
  runIngest(db, {
    crosswalkText,
    placesRows,
    measureIds: loadMeasures().map((m) => m.measureid),
    datasetId: 'qnzd-25i4',
    release: '2025',
    finishedAt: '2026-12-01T00:00:00.000Z',
  });
  return db;
}

/**
 * Fake fetchJson for the NPI and CDC NSSP sources, served from the fixtures.
 * NPI: the fixture page for the ZIP is returned for every search term on the first page (the
 * dedupe step handles repeats); later pages are empty so nothing is "capped".
 * NSSP: the fixture rows for the county in the query, or [] when there is no fixture.
 */
export function fakeFetchJson(opts: { failRespiratory?: boolean; failNpi?: boolean } = {}) {
  const urls: string[] = [];
  const fetchJson = async <T>(url: string): Promise<T> => {
    urls.push(url);
    const u = new URL(url);
    if (u.hostname === 'npiregistry.cms.hhs.gov') {
      if (opts.failNpi) throw new Error('HTTP 503 for NPI');
      const zip = u.searchParams.get('postal_code') ?? '';
      const file = path.join(fixtures, 'npi', `${zip}.json`);
      if (u.searchParams.get('skip') !== '0' || !existsSync(file)) return { result_count: 0, results: [] } as T;
      return JSON.parse(readFileSync(file, 'utf8')) as T;
    }
    if (u.pathname.includes('rdmq-nq56')) {
      if (opts.failRespiratory) throw new Error('HTTP 500 for CDC NSSP');
      const fips = /fips in\('(\d{5})'/.exec(u.searchParams.get('$where') ?? '')?.[1];
      const file = path.join(fixtures, 'respiratory', `${fips}.json`);
      return (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { rows: unknown[] }).rows : []) as T;
    }
    throw new Error(`Unexpected URL in test: ${url}`);
  };
  return { fetchJson, urls };
}

export const FIXED_NOW = new Date('2026-12-01T12:00:00.000Z');
