import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadSources } from '../src/config.js';
import { openDb } from '../src/db.js';
import { Cache, mapLimit } from '../src/sources/cache.js';
import {
  classify,
  countProviders,
  getProviderCounts,
  loadProviderGroups,
  practicesIn,
  type NpiResult,
} from '../src/sources/npi.js';
import { getRespiratoryActivity, normalizeFips, respiratoryUrl, summarizeRespiratory, type NsspRow } from '../src/sources/respiratory.js';

const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));
const readFixture = <T>(rel: string): T => JSON.parse(readFileSync(path.join(fixtures, rel), 'utf8')) as T;
const sources = loadSources();
const groups = loadProviderGroups();

describe('Cache', () => {
  it('returns hits until the TTL expires', async () => {
    let now = 1_000_000;
    const cache = new Cache(openDb(':memory:'), () => now);
    let calls = 0;
    const fetch = async () => ({ n: ++calls });
    expect(await cache.getOrFetch('k', 60, fetch)).toMatchObject({ value: { n: 1 }, fromCache: false });
    now += 59_999;
    expect(await cache.getOrFetch('k', 60, fetch)).toMatchObject({ value: { n: 1 }, fromCache: true });
    now += 1;
    expect(await cache.getOrFetch('k', 60, fetch)).toMatchObject({ value: { n: 2 }, fromCache: false });
    expect(calls).toBe(2);
  });

  it('shares one fetch between concurrent callers and does not cache errors', async () => {
    const cache = new Cache(openDb(':memory:'));
    let calls = 0;
    const slow = () => new Promise<number>((r) => setTimeout(() => r(++calls), 10));
    const [a, b] = await Promise.all([cache.getOrFetch('k', 60, slow), cache.getOrFetch('k', 60, slow)]);
    expect(a.value).toBe(1);
    expect(b.value).toBe(1);
    expect(calls).toBe(1);

    await expect(cache.getOrFetch('bad', 60, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(cache.get('bad')).toBeUndefined();
  });

  it('prunes expired entries', () => {
    let now = 0;
    const cache = new Cache(openDb(':memory:'), () => now);
    cache.set('a', 1, 10);
    cache.set('b', 2, 100);
    now = 50_000;
    expect(cache.prune()).toBe(1);
    expect(cache.get('b')?.value).toBe(2);
  });
});

describe('mapLimit', () => {
  it('keeps result order and never exceeds the limit', async () => {
    let active = 0;
    let peak = 0;
    const out = await mapLimit([5, 1, 3, 2, 4], 2, async (n) => {
      peak = Math.max(peak, ++active);
      await new Promise((r) => setTimeout(r, n));
      active--;
      return n * 10;
    });
    expect(out).toEqual([50, 10, 30, 20, 40]);
    expect(peak).toBe(2);
  });
});

describe('NPI classification', () => {
  const p = (code: string, extra: Partial<NpiResult> = {}): NpiResult => ({
    number: code,
    taxonomies: [{ code: '000000000X', primary: false }, { code, primary: true }],
    ...extra,
  });

  it('classifies by the primary taxonomy code, first matching group wins', () => {
    expect(classify(p('207Q00000X'), groups)).toBe('primary_care'); // family medicine
    expect(classify(p('363LP0808X'), groups)).toBe('mental_health'); // psych NP, not primary care
    expect(classify(p('2084P0800X'), groups)).toBe('mental_health'); // psychiatry
    expect(classify(p('2084N0400X'), groups)).toBeUndefined(); // neurology is not mental health
    expect(classify(p('207RC0000X'), groups)).toBeUndefined(); // cardiology: specialists aren't counted
    expect(classify(p('282N00000X'), groups)).toBe('hospital');
    expect(classify(p('283Q00000X'), groups)).toBe('hospital'); // psychiatric hospital counts as a hospital
    expect(classify(p('1223G0001X'), groups)).toBe('dental');
    expect(classify(p('333600000X'), groups)).toBe('pharmacy');
    expect(classify(p('104100000X'), groups)).toBeUndefined(); // non-clinical social worker
    expect(classify({ number: 1, taxonomies: [{ code: '207Q00000X' }] }, groups)).toBe('primary_care'); // no primary flag -> first
  });

  it('counts only LOCATION addresses in the ZIP (fixture 10025)', () => {
    const { results } = readFixture<{ results: NpiResult[] }>('npi/10025.json');
    const inZip = results.filter((r) => practicesIn(r, '10025'));
    expect(inZip.length).toBeGreaterThan(0);
    expect(inZip.length).toBeLessThan(results.length); // some match only by mailing address
    expect(practicesIn({ number: 1, addresses: [{ address_purpose: 'MAILING', postal_code: '10025' }] }, '10025')).toBe(false);
    expect(practicesIn({ number: 1, addresses: [{ address_purpose: 'LOCATION', postal_code: '100251234' }] }, '10025')).toBe(true);
  });

  it('dedupes by NPI and splits individuals from organizations', () => {
    const loc = [{ address_purpose: 'LOCATION', postal_code: '48104' }];
    const rows: NpiResult[] = [
      p('207Q00000X', { number: 1, enumeration_type: 'NPI-1', addresses: loc }),
      p('207Q00000X', { number: 1, enumeration_type: 'NPI-1', addresses: loc }), // duplicate from another search
      p('261QP2300X', { number: 2, enumeration_type: 'NPI-2', addresses: loc }),
      p('207Q00000X', { number: 3, enumeration_type: 'NPI-1', addresses: [{ address_purpose: 'MAILING', postal_code: '48104' }] }),
      p('207Q00000X', { number: 4, enumeration_type: 'NPI-1', addresses: loc, basic: { status: 'D' } }), // deactivated
    ];
    const c = countProviders('48104', rows, groups, new Set(['dental']));
    expect(c.groups.find((g) => g.id === 'primary_care')).toEqual({
      id: 'primary_care', label: 'Primary care', total: 2, individuals: 1, organizations: 1, capped: false,
    });
    expect(c.groups.find((g) => g.id === 'dental')).toMatchObject({ total: 0, capped: true });
    expect(c.totalInGroups).toBe(2);
  });

  it('counts hospitals as organizations only', () => {
    const loc = [{ address_purpose: 'LOCATION', postal_code: '10025' }];
    const c = countProviders('10025', [
      p('282N00000X', { number: 1, enumeration_type: 'NPI-2', addresses: loc }),
      p('282N00000X', { number: 2, enumeration_type: 'NPI-1', addresses: loc }), // individual with a hospital code
    ], groups);
    expect(c.groups.find((g) => g.id === 'hospital')).toMatchObject({ total: 1, individuals: 0, organizations: 1 });
  });
});

describe('getProviderCounts (search step, fake API)', () => {
  const loc = [{ address_purpose: 'LOCATION', postal_code: '48104' }];
  /** Fake NPI API: "Family Medicine" has 450 hits (3 pages), "Dent*" hits the cap, the rest are empty. */
  function fakeApi() {
    const urls: string[] = [];
    const fetchJson = async <T>(url: string): Promise<T> => {
      urls.push(url);
      const q = new URL(url).searchParams;
      const term = q.get('taxonomy_description');
      const skip = Number(q.get('skip'));
      const page = (n: number, code: string, base: number) =>
        Array.from({ length: n }, (_, i) => ({ number: base + skip + i, enumeration_type: 'NPI-1', addresses: loc, taxonomies: [{ code, primary: true }] }));
      if (term === 'Family Medicine') return { result_count: 0, results: page(Math.max(0, Math.min(200, 450 - skip)), '207Q00000X', 0) } as T;
      if (term === 'Dent*') return { results: page(200, '1223G0001X', 100_000) } as T;
      if (term === 'Primary Care') return { Errors: [{ description: 'No taxonomy codes found with entered description' }] } as T;
      return { result_count: 0, results: [] } as T;
    };
    return { urls, fetchJson };
  }

  it('pages each term until a short page, flags the cap, and caches the result', async () => {
    const api = fakeApi();
    const cache = new Cache(openDb(':memory:'));
    const first = await getProviderCounts('48104', { sources, groups, cache, fetchJson: api.fetchJson });
    const c = first.value;
    expect(c.groups.find((g) => g.id === 'primary_care')).toMatchObject({ total: 450, capped: false });
    expect(c.groups.find((g) => g.id === 'dental')).toMatchObject({ total: 1200, capped: true }); // 6 pages of 200
    const terms = groups.flatMap((g) => g.searchTerms).length;
    // Family Medicine: 3 pages; Dent*: 6 pages (skip 0..1000); every other term: 1 page.
    expect(c.requests).toBe(terms - 2 + 3 + 6);
    expect(api.urls.every((u) => u.includes('postal_code=48104'))).toBe(true);

    const second = await getProviderCounts('48104', { sources, groups, cache, fetchJson: api.fetchJson });
    expect(second.fromCache).toBe(true);
    expect(api.urls).toHaveLength(c.requests); // no new requests
  });
});

describe('respiratory (CDC NSSP)', () => {
  const rows = (fips: string) => readFixture<{ rows: NsspRow[] }>(`respiratory/${fips}.json`).rows;

  it('uses county values when CDC has them (Washtenaw, 26161)', () => {
    const r = summarizeRespiratory(rows('26161'), '26161')!;
    expect(r.weekEnd).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(r.stateFips).toBe('26000');
    for (const i of ['flu', 'covid', 'rsv'] as const) {
      expect(r.illnesses[i].scope).toBe('county');
      expect(r.illnesses[i].level).not.toMatch(/Data Unavailable|Limited Data/);
    }
    expect(r.hsa).toBeTruthy();
    expect(r.us?.flu.level).toBeTruthy();
  });

  it('falls back to the state when the county is unavailable (New York County, Philadelphia)', () => {
    for (const fips of ['36061', '42101']) {
      const r = summarizeRespiratory(rows(fips), fips)!;
      for (const i of ['flu', 'covid', 'rsv'] as const) {
        expect(r.illnesses[i].scope).toBe('state');
        expect(r.illnesses[i].level).not.toBe('Data Unavailable');
      }
    }
  });

  it('matches CDC rows whose numeric fips lost the leading zero (AK, AZ, CA, ...)', () => {
    // Real shape (week ending 2026-11-21): Alaska's state row is fips "2000", Yukon-Koyukuk "2290".
    const week = '2026-11-21T00:00:00.000';
    const r = summarizeRespiratory(
      [
        { week_end: week, fips: '0', ed_flu_level: 'Moderate', ed_trends_influenza: 'Increasing' },
        { week_end: week, fips: '2000', trend_source: 'State', ed_flu_level: 'Moderate', ed_trends_influenza: 'Increasing', ed_covid_level: 'Low', ed_trends_covid: 'No Change', ed_rsv_level: 'Low', ed_trends_rsv: 'Increasing' },
        { week_end: week, fips: '2290', trend_source: 'HSA', hsa: 'Fairbanks North Star Borough, AK', ed_flu_level: 'Data Unavailable', ed_trends_influenza: 'Data Unavailable' },
      ],
      '02290',
    )!;
    expect(r).not.toBeNull();
    expect(r.illnesses.flu).toEqual({ level: 'Moderate', trend: 'Increasing', scope: 'state' });
    expect(r.illnesses.covid).toEqual({ level: 'Low', trend: 'No Change', scope: 'state' });
    expect(r.us?.flu.level).toBe('Moderate');
    expect(normalizeFips('2290')).toBe('02290');
    expect(normalizeFips('0')).toBe('0');
    expect(normalizeFips('26161')).toBe('26161');
  });

  it('falls back per illness (each illness picks county or state on its own)', () => {
    const week = '2026-11-21T00:00:00.000';
    const r = summarizeRespiratory(
      [
        { week_end: week, fips: '30075', ed_flu_level: 'Very Low', ed_trends_influenza: 'Sparse', ed_covid_level: 'Limited Data', ed_trends_covid: 'Limited Data', ed_rsv_level: '' },
        { week_end: week, fips: '30000', ed_flu_level: 'Low', ed_trends_influenza: 'Increasing', ed_covid_level: 'Low', ed_trends_covid: 'Increasing', ed_rsv_level: 'Low', ed_trends_rsv: 'Decreasing' },
        { week_end: '2026-11-14T00:00:00.000', fips: '30075', ed_flu_level: 'High' }, // older week: ignored
      ],
      '30075',
    )!;
    expect(r.illnesses.flu).toEqual({ level: 'Very Low', trend: 'Sparse', scope: 'county' });
    expect(r.illnesses.covid).toEqual({ level: 'Low', trend: 'Increasing', scope: 'state' });
    expect(r.illnesses.rsv).toEqual({ level: 'Low', trend: 'Decreasing', scope: 'state' });
    expect(r.us).toBeNull();
    expect(r.weekEnd).toBe('2026-11-21');
  });

  it('returns null with no rows for the county or state', () => {
    expect(summarizeRespiratory([], '26161')).toBeNull();
    expect(summarizeRespiratory([{ week_end: '2026-11-21', fips: '0' }], '26161')).toBeNull();
  });

  it('builds a filtered URL, validates FIPS, and caches by county', async () => {
    const url = new URL(respiratoryUrl('https://data.cdc.gov/resource/', 'rdmq-nq56', '26161'));
    expect(url.pathname).toBe('/resource/rdmq-nq56.json');
    expect(url.searchParams.get('$where')).toBe("fips in('26161','26000','0')");
    await expect(getRespiratoryActivity('2616', { sources })).rejects.toThrow('Invalid county FIPS');

    let calls = 0;
    const fetchJson = async <T>() => { calls++; return rows('26161') as T; };
    const cache = new Cache(openDb(':memory:'));
    await getRespiratoryActivity('26161', { sources, cache, fetchJson });
    const again = await getRespiratoryActivity('26161', { sources, cache, fetchJson });
    expect(again.fromCache).toBe(true);
    expect(calls).toBe(1);
  });
});
