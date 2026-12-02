import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/api.js';
import { loadMeasures, loadSources, type SourcesConfig } from '../src/config.js';
import { buildSnapshot } from '../src/snapshot/build.js';
import { ageCaveat, flagMeasure, stateAverageHiddenReason, type Flag } from '../src/snapshot/flags.js';
import type { SnapshotFacts } from '../src/snapshot/types.js';
import { Cache } from '../src/sources/cache.js';
import { FIXED_NOW, FIXTURE_ZIPS, NO_PLACES_ZCTA, fakeFetchJson, fixtureDb } from './helpers/fixture-app.js';

const sources = loadSources();
const measures = loadMeasures();
const T = sources.flags.thresholdPercentagePoints;

describe('flagMeasure', () => {
  const f = (value: number | null, ciLow: number | null, ciHigh: number | null, average: number | null) =>
    flagMeasure({ value, ciLow, ciHigh, average }, 2);

  it('uses the configured threshold of 2 points', () => {
    expect(T).toBe(2);
  });

  it('is similar when the CI includes the average, however big the gap', () => {
    expect(f(30, 20, 40, 25)).toBe('similar');
    expect(f(30, 25, 35, 25)).toBe('similar'); // average exactly on the CI bound
    expect(f(20, 15, 30, 30)).toBe('similar');
  });

  it('needs a gap of at least the threshold when the CI excludes the average', () => {
    expect(f(12.0, 11.5, 12.5, 10.1)).toBe('similar'); // gap 1.9: just under
    expect(f(12.0, 11.5, 12.5, 10.0)).toBe('higher'); // gap 2.0: exactly at the threshold
    expect(f(30.7, 30.0, 31.5, 28.7)).toBe('higher'); // 30.7 - 28.7 is 1.9999… in floating point
    expect(f(10.0, 9.5, 10.5, 12.1)).toBe('lower'); // gap 2.1: just over
    expect(f(10.0, 9.5, 10.5, 11.9)).toBe('similar');
  });

  it('returns null without a value or an average, and uses only the gap without a CI', () => {
    expect(f(null, null, null, 10)).toBeNull();
    expect(f(10, 9, 11, null)).toBeNull();
    expect(f(15, null, null, 10)).toBe('higher');
    expect(f(11, null, null, 10)).toBe('similar');
  });
});

describe('small-state rule', () => {
  const cfg = { minStateZctas: 10, minStateCoverage: 0.25 };
  it('hides averages from fewer than 10 ZCTAs or under 25% of the state', () => {
    expect(stateAverageHiddenReason(3, 414, cfg)).toMatch(/only 3 ZCTAs/); // OR FOODINSECU
    expect(stateAverageHiddenReason(15, 362, cfg)).toMatch(/15 of the state's 362/); // SD FOODINSECU
    expect(stateAverageHiddenReason(29, 29, cfg)).toBeNull(); // DC
    expect(stateAverageHiddenReason(10, 40, cfg)).toBeNull(); // exactly at both limits
    expect(stateAverageHiddenReason(9, 9, cfg)).not.toBeNull();
  });
});

describe('ageCaveat', () => {
  const cfg = sources.flags.ageCaveat;
  const flags = (entries: Record<string, Flag | null>) => new Map(Object.entries(entries));

  it('uses BPHIGH, DIABETES and CHECKUP, all three lower', () => {
    expect(cfg).toEqual({ measureIds: ['BPHIGH', 'DIABETES', 'CHECKUP'], minLower: 3 });
  });

  it('is on for 48104 (Ann Arbor) and off for 10025 (Upper West Side), using real 2025 flags vs. the state', () => {
    // 48104 vs MI: BPHIGH 20.5 [18.4–22.6] vs 36.4; DIABETES 5.4 [4.7–6.1] vs 11.9; CHECKUP 72.6 [69.3–75.6] vs 80.2.
    const ann = flags({
      BPHIGH: flagMeasure({ value: 20.5, ciLow: 18.4, ciHigh: 22.6, average: 36.4 }, T),
      DIABETES: flagMeasure({ value: 5.4, ciLow: 4.7, ciHigh: 6.1, average: 11.9 }, T),
      CHECKUP: flagMeasure({ value: 72.6, ciLow: 69.3, ciHigh: 75.6, average: 80.2 }, T),
    });
    expect(ageCaveat(ann, cfg)).toMatchObject({ on: true, lowerMeasures: ['BPHIGH', 'DIABETES', 'CHECKUP'] });
    // 10025 vs NY: BPHIGH 27.3 [25.6–29.5] vs 31.6; DIABETES 8.7 [7.9–9.8] vs 11.1; CHECKUP 80.5 [78.7–82.5] vs 80.3.
    const uws = flags({
      BPHIGH: flagMeasure({ value: 27.3, ciLow: 25.6, ciHigh: 29.5, average: 31.6 }, T),
      DIABETES: flagMeasure({ value: 8.7, ciLow: 7.9, ciHigh: 9.8, average: 11.1 }, T),
      CHECKUP: flagMeasure({ value: 80.5, ciLow: 78.7, ciHigh: 82.5, average: 80.3 }, T),
    });
    expect(ageCaveat(uws, cfg)).toMatchObject({ on: false, lowerMeasures: ['BPHIGH', 'DIABETES'] });
  });

  it('is off when a measure is missing or not lower', () => {
    expect(ageCaveat(flags({ BPHIGH: 'lower', DIABETES: 'lower', CHECKUP: null }), cfg).on).toBe(false);
    expect(ageCaveat(flags({ BPHIGH: 'lower', DIABETES: 'lower', CHECKUP: 'higher' }), cfg).on).toBe(false);
  });
});

/** App over the fixture DB with fake NPI/NSSP responses and a fixed clock. */
function fixtureApp(opts: { failRespiratory?: boolean; failNpi?: boolean; sources?: SourcesConfig } = {}) {
  const db = fixtureDb();
  const api = fakeFetchJson(opts);
  const app = buildApp({
    db,
    sources: opts.sources,
    cache: new Cache(db, () => FIXED_NOW.getTime()),
    fetchJson: api.fetchJson,
    snapshot: { now: () => FIXED_NOW },
  });
  return { app, db, api };
}

describe('GET /api/snapshot/:zip (fixture DB, fake sources)', () => {
  const { app } = fixtureApp();
  afterAll(() => app.close());
  const get = (zip: string) => app.inject({ method: 'GET', url: `/api/snapshot/${zip}` });

  it.each(['abc', '1234', '123456', '4810a', '48104-1234'])('400 for invalid ZIP %s', async (zip) => {
    const res = await get(zip);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ status: 'invalid' });
  });

  it('404 no_zcta for the PO-box ZIP 48106', async () => {
    const res = await get('48106');
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ status: 'no_zcta', zip: '48106' });
    expect(res.json().message).toMatch(/PO-box/);
  });

  it.each(FIXTURE_ZIPS.filter((z) => z !== '48106'))('snapshot for %s is stable', async (zip) => {
    const res = await get(zip);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchSnapshot();
  });

  it('assigns 42223 to TN and reports missing FOODINSECU', async () => {
    const f = (await get('42223')).json() as SnapshotFacts;
    expect(f.place).toMatchObject({ state: 'TN', county: 'Montgomery County', countyFips: '47125', multiState: true, landShareInState: 0.55 });
    expect(f.place.note).toMatch(/crosses a state line/);
    const food = f.measures.find((m) => m.id === 'FOODINSECU')!;
    expect(food).toMatchObject({ zip: null, flag: null, comparedTo: null });
    expect(f.measuresNote).toMatch(/Food insecurity/);
    expect(f.measures.map((m) => m.id)).toEqual(measures.map((m) => m.measureid));
  });

  it('falls back to the US average when the state average is hidden (one ZCTA per state in fixtures)', async () => {
    const f = (await get('48104')).json() as SnapshotFacts;
    for (const m of f.measures) {
      expect(m.state).toBeNull();
      expect(m.stateNote).toContain('only 1 ZCTA (minimum 10)');
      expect(m.comparedTo).toBe('us');
    }
    expect(f.providers.status).toBe('ok');
    expect(f.respiratory).toMatchObject({ status: 'ok', county: 'Washtenaw County' });
  });

  it('returns 200 with unavailable measures for a ZCTA without PLACES data; other sections still load', async () => {
    const res = await get(NO_PLACES_ZCTA);
    expect(res.statusCode).toBe(200);
    const f = res.json() as SnapshotFacts;
    expect(f.measuresStatus).toBe('unavailable');
    expect(f.measuresNote).toMatch(/no health estimates/);
    expect(f.measures).toHaveLength(measures.length);
    expect(f.measures.every((m) => m.zip === null && m.flag === null)).toBe(true);
    expect(f.ageCaveat.on).toBe(false);
    expect(f.providers.status).toBe('ok');
    // No NSSP fixture for PR: CDC returns no rows -> unavailable, not an error.
    expect(f.respiratory).toMatchObject({ status: 'unavailable' });
  });
});

describe('snapshot builder with the state comparison enabled', () => {
  it('compares with the state when the small-state rule allows it', async () => {
    const lenient = { ...sources, flags: { ...sources.flags, minStateZctas: 1, minStateCoverage: 0 } };
    const db = fixtureDb();
    const r = await buildSnapshot('59317', { db, sources: lenient, measures, fetchJson: fakeFetchJson().fetchJson, now: () => FIXED_NOW });
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    // The fixture "state" is just this ZCTA, so the state average equals the ZIP value: all similar.
    for (const m of r.facts.measures) {
      expect(m.comparedTo).toBe('state');
      expect(m.state?.value).toBe(m.zip?.value);
      expect(m.flag).toBe('similar');
    }
  });
});

describe('partial results', () => {
  it('marks respiratory unavailable when its fetch throws; the rest is returned', async () => {
    const { app } = fixtureApp({ failRespiratory: true });
    const res = await app.inject({ method: 'GET', url: '/api/snapshot/48104' });
    await app.close();
    expect(res.statusCode).toBe(200);
    const f = res.json() as SnapshotFacts;
    expect(f.respiratory).toEqual({ status: 'unavailable', error: expect.stringMatching(/HTTP 500 for CDC NSSP/) });
    expect(f.providers.status).toBe('ok');
    expect(f.measures.filter((m) => m.zip).length).toBe(10);
    expect(f.sources.find((s) => s.name.includes('NSSP'))?.period).toBe('unavailable');
  });

  it('marks providers unavailable when NPI fails', async () => {
    const { app } = fixtureApp({ failNpi: true });
    const res = await app.inject({ method: 'GET', url: '/api/snapshot/59317' });
    await app.close();
    expect(res.statusCode).toBe(200);
    const f = res.json() as SnapshotFacts;
    expect(f.providers).toMatchObject({ status: 'unavailable' });
    expect(f.respiratory.status).toBe('ok');
  });

  it('fetches NPI and respiratory in parallel', async () => {
    const db = fixtureDb();
    const started: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = <T>(name: string, value: T) => async () => {
      started.push(name);
      if (started.length === 2) release();
      await gate; // resolves only once both calls have started
      return { value, fetchedAt: FIXED_NOW, fromCache: false };
    };
    const r = await buildSnapshot('48104', {
      db,
      sources,
      measures,
      getProviders: slow('npi', { zip: '48104', groups: [], totalInGroups: 0, requests: 0 }),
      getRespiratory: slow('resp', null),
      now: () => FIXED_NOW,
    });
    expect(started.sort()).toEqual(['npi', 'resp']);
    expect(r.status).toBe('ok');
  });
});
