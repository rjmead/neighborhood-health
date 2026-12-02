import Database from 'better-sqlite3';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/api.js';

describe('GET /api/health', () => {
  const app = buildApp();
  afterAll(() => app.close());

  it('returns ok', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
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
