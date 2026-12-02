import Database from 'better-sqlite3';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/api.js';
import { openDb } from '../src/db.js';
import { Cache } from '../src/sources/cache.js';
import { fixtureDb } from './helpers/fixture-app.js';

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
      db: { ok: true },
      ingest: { datasetId: 'qnzd-25i4', release: '2025', rows: 39, zctas: 4, finishedAt: '2026-12-01T00:00:00.000Z' },
      zctas: { total: 5, withPlaces: 4 },
      cache: { entries: 1 },
    });
  });

  it('works on an empty DB (before the first ingest)', async () => {
    const empty = buildApp({ db: openDb(':memory:') });
    const res = await empty.inject({ method: 'GET', url: '/api/health' });
    await empty.close();
    expect(res.json()).toMatchObject({ ok: true, ingest: null, zctas: { total: 0, withPlaces: 0 } });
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
