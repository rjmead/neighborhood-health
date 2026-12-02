import Database from 'better-sqlite3';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp, NOT_INGESTED_MESSAGE } from '../src/api.js';
import { openDb } from '../src/db.js';
import { Cache } from '../src/sources/cache.js';
import { fakeFetchJson, fixtureDb } from './helpers/fixture-app.js';

describe('GET /api/health', () => {
  const db = fixtureDb();
  new Cache(db).set('k', 1, 60);
  const app = buildApp({ db });
  afterAll(() => app.close());

  it('reports DB, latest ingest, ZCTA counts and cache size', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      ok: true,
      db: { ok: true, ready: true },
      ingest: { datasetId: 'qnzd-25i4', release: '2025', rows: 39, zctas: 4, finishedAt: '2026-12-01T00:00:00.000Z' },
      zctas: { total: 5, withPlaces: 4 },
      cache: { entries: 1 },
    });
  });

  it('works on an empty DB (before the first ingest)', async () => {
    const empty = buildApp({ db: openDb(':memory:') });
    const res = await empty.inject({ method: 'GET', url: '/api/health' });
    await empty.close();
    expect(res.json()).toMatchObject({
      ok: true,
      db: { ok: true, ready: false, message: NOT_INGESTED_MESSAGE },
      ingest: null,
      zctas: { total: 0, withPlaces: 0 },
    });
  });
});

describe('fresh clone (no ingest yet)', () => {
  it('answers the snapshot routes with 503 and "run npm run ingest", without touching the network', async () => {
    const { fetchJson, urls } = fakeFetchJson();
    const app = buildApp({ db: openDb(':memory:'), fetchJson });
    for (const url of ['/api/snapshot/48104', '/api/snapshot/48104/summary', '/api/snapshot/12ab']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(503);
      expect(res.json()).toEqual({ status: 'not_ingested', message: NOT_INGESTED_MESSAGE });
    }
    await app.close();
    expect(NOT_INGESTED_MESSAGE).toContain('npm run ingest');
    expect(urls).toEqual([]);
  });

  it('serves snapshots once the DB is loaded (checked per request, no restart)', async () => {
    const db = openDb(':memory:');
    const { fetchJson } = fakeFetchJson();
    const app = buildApp({ db, fetchJson });
    expect((await app.inject({ method: 'GET', url: '/api/snapshot/48104' })).statusCode).toBe(503);
    const loaded = fixtureDb();
    for (const table of ['zcta', 'measure_value', 'aggregate', 'ingest_run']) {
      const rows = loaded.prepare(`SELECT * FROM ${table}`).all() as Record<string, unknown>[];
      for (const r of rows) {
        const cols = Object.keys(r);
        db.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((c) => r[c]));
      }
    }
    expect((await app.inject({ method: 'GET', url: '/api/snapshot/48104' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/snapshot/48106' })).statusCode).toBe(404);
    await app.close();
  });
});

describe('better-sqlite3', () => {
  it('loads the native module and runs a query', () => {
    const db = new Database(':memory:');
    const row = db.prepare('select 1 + 1 as two').get() as { two: number };
    expect(row.two).toBe(2);
    db.close();
  });
});

describe('offline test guard (test/setup/no-network.ts)', () => {
  it('blocks real network requests from tests', async () => {
    await expect(fetch('https://data.cdc.gov/')).rejects.toThrow(/Network access is disabled in tests/);
  });
});
