import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { openDb, type Db } from '../src/db.js';
import { parseCrosswalk } from '../src/ingest/crosswalk.js';
import { computeAggregates, runIngest } from '../src/ingest/ingest.js';
import { placesPageUrl, toNum, type PlacesRow } from '../src/ingest/places.js';

const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));
const MEASURES = ['DIABETES', 'OBESITY', 'BPHIGH', 'DEPRESSION', 'MHLTH', 'CSMOKING', 'LPA', 'ACCESS2', 'CHECKUP', 'FOODINSECU'];
const HEADER =
  '﻿OID_ZCTA5_20|GEOID_ZCTA5_20|NAMELSAD_ZCTA5_20|AREALAND_ZCTA5_20|AREAWATER_ZCTA5_20|MTFCC_ZCTA5_20|CLASSFP_ZCTA5_20|FUNCSTAT_ZCTA5_20|OID_COUNTY_20|GEOID_COUNTY_20|NAMELSAD_COUNTY_20|AREALAND_COUNTY_20|AREAWATER_COUNTY_20|MTFCC_COUNTY_20|CLASSFP_COUNTY_20|FUNCSTAT_COUNTY_20|AREALAND_PART|AREAWATER_PART';

/** Builds a crosswalk line with only the columns the parser reads filled in. */
function cw(zcta: string, county: string, land: number, water: number, countyName = `County ${county}`): string {
  return `1|${zcta}|||||||1|${county}|${countyName}||||||${land}|${water}`;
}

describe('parseCrosswalk', () => {
  it('handles the BOM and skips rows with an empty ZCTA', () => {
    const text = readFileSync(path.join(fixtures, 'crosswalk-head.txt'), 'utf8');
    expect(text.charCodeAt(0)).toBe(0xfeff);
    // Every data row in the head fixture has an empty ZCTA (county land outside any ZCTA).
    expect(parseCrosswalk(text).size).toBe(0);
    // With a real row appended after the BOM header, only that row is used.
    const map = parseCrosswalk(`${text.trimEnd()}
${cw('48104', '26161', 10, 0)}`);
    expect([...map.keys()]).toEqual(['48104']);
    expect(map.get('48104')!.state).toBe('MI');
  });

  it('assigns the cross-state ZCTA 42223 to TN (largest land area)', () => {
    const map = parseCrosswalk(readFileSync(path.join(fixtures, 'crosswalk-zips.txt'), 'utf8'));
    expect([...map.keys()].sort()).toEqual(['10025', '42223', '48104', '59317']);
    const fc = map.get('42223')!;
    expect(fc.state).toBe('TN');
    expect(fc.stateFips).toBe('47');
    expect(fc.multiState).toBe(true);
    expect(fc.landShare).toBeCloseTo(31013818 / (31013818 + 25233712), 6);
    expect(fc.landShare).toBeCloseTo(0.551, 3);
    expect(map.get('10025')).toMatchObject({ state: 'NY', multiState: false, landShare: 1 });
    expect(map.get('59317')!.state).toBe('MT');
    expect(map.get('48104')!.state).toBe('MI');
  });

  it('sums land across counties of the same state before comparing', () => {
    // KY has 2 counties (30 + 30 = 60) vs TN 50 -> KY wins.
    const map = parseCrosswalk([HEADER, cw('11111', '21001', 30, 0), cw('11111', '21003', 30, 0), cw('11111', '47001', 50, 0)].join('\n'));
    expect(map.get('11111')).toMatchObject({ state: 'KY', multiState: true });
    expect(map.get('11111')!.landShare).toBeCloseTo(60 / 110, 9);
    // County land tie inside KY -> lowest county GEOID; TN's bigger county is not eligible.
    expect(map.get('11111')).toMatchObject({ countyFips: '21001', countyName: 'County 21001' });
  });

  it('picks the main county by largest land within the assigned state', () => {
    const map = parseCrosswalk([HEADER, cw('55555', '26001', 10, 0), cw('55555', '26003', 70, 0), cw('55555', '26005', 20, 0)].join('\n'));
    expect(map.get('55555')).toMatchObject({ state: 'MI', countyFips: '26003', countyName: 'County 26003', multiState: false });
  });

  it('breaks land ties by water area, then by lowest FIPS', () => {
    const map = parseCrosswalk(
      [
        HEADER,
        cw('22222', '47001', 100, 5), // TN
        cw('22222', '21001', 100, 9), // KY: same land, more water -> wins
        cw('33333', '47001', 100, 5), // TN
        cw('33333', '21001', 100, 5), // KY: full tie -> lowest FIPS (21) wins
        cw('44444', '30001', 0, 10), // all-water ZCTA: land_share = 1
        '',
        cw('', '30001', 999, 0), // empty ZCTA -> skipped
      ].join('\r\n'),
    );
    expect(map.get('22222')!.state).toBe('KY');
    expect(map.get('33333')!.state).toBe('KY');
    expect(map.get('44444')).toMatchObject({ state: 'MT', landShare: 1, multiState: false });
    expect(map.size).toBe(3);
  });
});

describe('places helpers', () => {
  it('parses numeric strings and treats empty as null', () => {
    expect(toNum('5.4')).toBe(5.4);
    expect(toNum('')).toBeNull();
    expect(toNum(undefined)).toBeNull();
    expect(toNum('abc')).toBeNull();
  });

  it('builds a filtered, ordered page URL', () => {
    const url = new URL(placesPageUrl({ baseUrl: 'https://data.cdc.gov/resource/', datasetId: 'qnzd-25i4', measureIds: ['A', 'B'], limit: 50000, offset: 100000 }));
    expect(url.pathname).toBe('/resource/qnzd-25i4.json');
    expect(url.searchParams.get('$where')).toBe("measureid in('A','B') AND datavaluetypeid='CrdPrv'");
    expect(url.searchParams.get('$order')).toBe(':id');
    expect(url.searchParams.get('$offset')).toBe('100000');
  });
});

describe('computeAggregates (weighted mean)', () => {
  function seed(db: Db): void {
    const z = db.prepare(
      "INSERT INTO zcta (zcta, state_fips, state, county_fips, county_name, land_share, multi_state, has_places, pop18plus) VALUES (?, ?, ?, '', '', 1, 0, 1, ?)",
    );
    z.run('00001', '26', 'MI', 100);
    z.run('00002', '26', 'MI', 300);
    z.run('00003', '26', 'MI', 0); // zero weight -> excluded
    z.run('00004', '30', 'MT', 600);
    z.run('00005', '30', 'MT', null); // null weight -> excluded
    const m = db.prepare("INSERT INTO measure_value (zcta, measure_id, value, year, release) VALUES (?, ?, ?, 2023, '2025')");
    m.run('00001', 'X', 10);
    m.run('00002', 'X', 20);
    m.run('00003', 'X', 99);
    m.run('00004', 'X', 5);
    m.run('00005', 'X', 99);
    m.run('00001', 'Y', null); // null value -> excluded
    m.run('00002', 'Y', 8);
  }

  it('weights by adults 18+ and excludes NULL values and zero weights', () => {
    const db = openDb(':memory:');
    seed(db);
    expect(computeAggregates(db)).toBe(5); // MI/X, MT/X, MI/Y, US/X, US/Y
    const get = (scope: string, id: string, m: string) =>
      db.prepare('SELECT value, zcta_count, weight_total FROM aggregate WHERE scope=? AND scope_id=? AND measure_id=?').get(scope, id, m);
    // MI X: (10*100 + 20*300) / 400 = 17.5
    expect(get('state', 'MI', 'X')).toEqual({ value: 17.5, zcta_count: 2, weight_total: 400 });
    expect(get('state', 'MT', 'X')).toEqual({ value: 5, zcta_count: 1, weight_total: 600 });
    // US X: (1000 + 6000 + 3000) / 1000 = 10
    expect(get('us', 'US', 'X')).toEqual({ value: 10, zcta_count: 3, weight_total: 1000 });
    expect(get('us', 'US', 'Y')).toEqual({ value: 8, zcta_count: 1, weight_total: 300 });
    db.close();
  });
});

describe('runIngest on the Phase 0 fixtures', () => {
  const crosswalkText = readFileSync(path.join(fixtures, 'crosswalk-zips.txt'), 'utf8');
  const placesRows = ['10025', '42223', '48104', '48106', '59317'].flatMap(
    (zip) => JSON.parse(readFileSync(path.join(fixtures, 'places', `${zip}.json`), 'utf8')) as PlacesRow[],
  );
  const input = { crosswalkText, placesRows, measureIds: MEASURES, datasetId: 'qnzd-25i4', release: '2025' };

  it('loads ZCTAs, measures and aggregates; re-running replaces instead of duplicating', () => {
    const db = openDb(':memory:');
    const first = runIngest(db, input);
    expect(first).toMatchObject({ zctas: 4, hasPlaces: 4, multiState: 1, unmatchedZctas: [], measureRows: 39 });

    // 48104: all 10 measures with values equal to the raw strings.
    const raw48104 = placesRows.filter((r) => r.locationname === '48104');
    const rows48104 = db.prepare("SELECT * FROM measure_value WHERE zcta = '48104'").all() as {
      measure_id: string; value: number; ci_low: number; ci_high: number; year: number;
    }[];
    expect(rows48104).toHaveLength(10);
    for (const r of raw48104) {
      const got = rows48104.find((x) => x.measure_id === r.measureid)!;
      expect(got.value).toBe(Number(r.data_value));
      expect(got.ci_low).toBe(Number(r.low_confidence_limit));
      expect(got.ci_high).toBe(Number(r.high_confidence_limit));
      expect(got.year).toBe(Number(r.year));
    }
    const z48104 = db.prepare("SELECT * FROM zcta WHERE zcta = '48104'").get() as Record<string, unknown>;
    expect(z48104).toMatchObject({ state: 'MI', has_places: 1, population: Number(raw48104[0]!.totalpopulation), pop18plus: Number(raw48104[0]!.totalpop18plus) });
    const [lon, lat] = raw48104[0]!.geolocation!.coordinates!;
    expect(z48104.lat).toBe(Number(lat));
    expect(z48104.lon).toBe(Number(lon));

    // 42223: 9 measures, no FOODINSECU, assigned to TN.
    const ms42223 = (db.prepare("SELECT measure_id FROM measure_value WHERE zcta = '42223'").all() as { measure_id: string }[]).map((r) => r.measure_id);
    expect(ms42223).toHaveLength(9);
    expect(ms42223).not.toContain('FOODINSECU');
    expect(db.prepare("SELECT state, multi_state FROM zcta WHERE zcta = '42223'").get()).toEqual({ state: 'TN', multi_state: 1 });
    // Main county is picked within the assigned state.
    expect(db.prepare("SELECT county_fips, county_name FROM zcta WHERE zcta = '42223'").get())
      .toEqual({ county_fips: '47125', county_name: 'Montgomery County' });
    expect(db.prepare("SELECT county_fips, county_name FROM zcta WHERE zcta = '48104'").get())
      .toEqual({ county_fips: '26161', county_name: 'Washtenaw County' });

    // 48106 has no ZCTA.
    expect(db.prepare("SELECT 1 FROM zcta WHERE zcta = '48106'").get()).toBeUndefined();

    const counts = () => db.prepare('SELECT (SELECT COUNT(*) FROM zcta) z, (SELECT COUNT(*) FROM measure_value) m, (SELECT COUNT(*) FROM aggregate) a').get();
    const before = counts();
    const usBefore = db.prepare("SELECT * FROM aggregate WHERE scope = 'us' ORDER BY measure_id").all();
    expect(usBefore).toHaveLength(10);

    const second = runIngest(db, input);
    expect(second).toEqual(first);
    expect(counts()).toEqual(before);
    expect(db.prepare("SELECT * FROM aggregate WHERE scope = 'us' ORDER BY measure_id").all()).toEqual(usBefore);
    expect(db.prepare('SELECT COUNT(*) n FROM ingest_run').get()).toEqual({ n: 2 });
    db.close();
  });

  it('reports PLACES ZCTAs missing from the crosswalk instead of dropping them silently', () => {
    const db = openDb(':memory:');
    const stray: PlacesRow = { ...placesRows[0]!, locationname: '99999' };
    const s = runIngest(db, { ...input, placesRows: [...placesRows, stray] });
    expect(s.unmatchedZctas).toEqual(['99999']);
    db.close();
  });

  it('fills only missing (ZCTA, measure) pairs from the fallback release', () => {
    const db = openDb(':memory:');
    // A PA ZCTA that exists only in the fallback release.
    const paLine = '1|19102|ZCTA5 19102|1000|0|G6350|B5|S|2|42101|Philadelphia County|1|1|G4020|H1|A|1000|0';
    const row = (zcta: string, measureid: string, value: string, extra: Partial<PlacesRow> = {}): PlacesRow => ({
      locationname: zcta, measureid, datavaluetypeid: 'CrdPrv', data_value: value,
      low_confidence_limit: '1', high_confidence_limit: '99', year: '2022',
      totalpopulation: '7568', totalpop18plus: '7264',
      geolocation: { type: 'Point', coordinates: [-75.17, 39.95] }, ...extra,
    });
    const fallbackRows = [
      row('42223', 'FOODINSECU', '15.0'), // gap in primary -> filled
      row('48104', 'DIABETES', '99.9', { totalpop18plus: '1' }), // primary has it -> ignored, pop not overwritten
      row('19102', 'DIABETES', '5.3'), // fallback-only ZCTA
    ];
    const s = runIngest(db, {
      ...input,
      crosswalkText: `${crosswalkText.trimEnd()}\n${paLine}\n`,
      fallback: { rows: fallbackRows, release: '2024' },
    });
    expect(s).toMatchObject({ fallbackRows: 3, fallbackMeasureRows: 2, fallbackOnlyZctas: 1, hasPlaces: 5, measureRows: 41 });

    const mv = (z: string, m: string) =>
      db.prepare('SELECT value, year, release FROM measure_value WHERE zcta = ? AND measure_id = ?').get(z, m);
    expect(mv('42223', 'FOODINSECU')).toEqual({ value: 15, year: 2022, release: '2024' });
    expect(mv('48104', 'DIABETES')).toMatchObject({ release: '2025', year: 2023 });
    expect((mv('48104', 'DIABETES') as { value: number }).value).not.toBe(99.9);
    expect(mv('19102', 'DIABETES')).toEqual({ value: 5.3, year: 2022, release: '2024' });
    expect(db.prepare("SELECT state, has_places, pop18plus FROM zcta WHERE zcta = '19102'").get())
      .toEqual({ state: 'PA', has_places: 1, pop18plus: 7264 });
    expect((db.prepare("SELECT pop18plus FROM zcta WHERE zcta = '48104'").get() as { pop18plus: number }).pop18plus).not.toBe(1);

    // Aggregates record the year range when releases are mixed.
    const agg = (id: string, m: string) =>
      db.prepare('SELECT year, min_year, zcta_count FROM aggregate WHERE scope_id = ? AND measure_id = ?').get(id, m);
    expect(agg('PA', 'DIABETES')).toEqual({ year: 2022, min_year: 2022, zcta_count: 1 });
    expect(agg('US', 'DIABETES')).toMatchObject({ year: 2023, min_year: 2022 });
    expect((db.prepare('SELECT release FROM ingest_run').get() as { release: string }).release).toBe('2025 (gaps from 2024)');
    db.close();
  });
});
