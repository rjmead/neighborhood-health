import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { catalogUrl, checkReleases, describeCheck, parseCatalog, parseRelease } from '../src/ingest/releases.js';
import { fixtures } from './helpers/fixture-app.js';

const catalog = JSON.parse(readFileSync(path.join(fixtures, 'catalog', 'places-zcta.json'), 'utf8')) as unknown;

describe('PLACES release detection (npm run refresh)', () => {
  it('parses the release year from tabular ZCTA dataset names only', () => {
    expect(parseRelease('PLACES: Local Data for Better Health, ZCTA Data, 2025 release')).toBe(2025);
    expect(parseRelease('PLACES: Local Data for Better Health, ZCTA Data 2024 release')).toBe(2024);
    expect(parseRelease('PLACES: ZCTA Data (GIS Friendly Format), 2025 release')).toBeNull();
    expect(parseRelease('PLACES: Local Data for Better Health, County Data 2021 release')).toBeNull();
    expect(parseRelease('Non-Medical Factor Measures for ZCTA, ACS 2017-2021')).toBeNull();
  });

  it('lists the ZCTA releases in the real catalog response, newest first', () => {
    const releases = parseCatalog(catalog);
    expect(releases.map((r) => `${r.release}:${r.datasetId}`)).toEqual([
      '2025:qnzd-25i4',
      '2024:4r2x-hcfq',
      '2023:9umn-c3jf',
      '2022:gd4x-jyhw',
      '2021:s85h-9xpy',
      '2020:fbbf-hgkc',
    ]);
    expect(releases[0]!.dataUpdatedAt).toBe('2025-12-12T16:09:22.000Z');
  });

  it('reports nothing newer for the pinned 2025 release', () => {
    const c = checkReleases(parseCatalog(catalog), { datasetId: 'qnzd-25i4', release: '2025' });
    expect(c.newer).toEqual([]);
    expect(c.pinnedListing?.datasetId).toBe('qnzd-25i4');
    expect(describeCheck(c, '2026-12-02T01:00:46.007Z').join('\n')).toMatch(/No newer PLACES ZCTA release found \(latest listed: 2025, qnzd-25i4\)/);
  });

  it('reports (but does not pick) a newer release, and explains how to switch', () => {
    const body = {
      results: [
        { resource: { id: 'abcd-1234', name: 'PLACES: Local Data for Better Health, ZCTA Data, 2026 release', data_updated_at: '2026-12-10T00:00:00.000Z' } },
        ...(catalog as { results: unknown[] }).results,
      ],
    };
    const c = checkReleases(parseCatalog(body), { datasetId: 'qnzd-25i4', release: '2025' });
    expect(c.newer.map((r) => r.datasetId)).toEqual(['abcd-1234']);
    const text = describeCheck(c, '2026-12-02T01:00:46.007Z').join('\n');
    expect(text).toContain('2026: abcd-1234');
    expect(text).toContain('config/sources.json');
  });

  it('flags a pinned dataset that CDC updated after the last ingest, or that disappeared', () => {
    const releases = parseCatalog(catalog);
    const c = checkReleases(releases, { datasetId: 'qnzd-25i4', release: '2025' });
    expect(describeCheck(c, '2025-01-01T00:00:00.000Z').join('\n')).toMatch(/after the last ingest/);
    const gone = checkReleases(releases, { datasetId: 'zzzz-0000', release: '2025' });
    expect(describeCheck(gone, null).join('\n')).toMatch(/not in the data.cdc.gov catalog/);
  });

  it('tolerates unexpected catalog shapes', () => {
    expect(parseCatalog(null)).toEqual([]);
    expect(parseCatalog({ results: 'x' })).toEqual([]);
    expect(parseCatalog({ results: [{}, { resource: { id: 1, name: 'PLACES: ZCTA Data, 2030 release' } }] })).toEqual([]);
  });

  it('queries the Socrata catalog for data.cdc.gov', () => {
    const u = new URL(catalogUrl());
    expect(u.hostname).toBe('api.us.socrata.com');
    expect(u.searchParams.get('domains')).toBe('data.cdc.gov');
  });
});
