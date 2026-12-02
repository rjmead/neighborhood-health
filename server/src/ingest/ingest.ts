import type { Db } from '../db.js';
import { parseCrosswalk } from './crosswalk.js';
import { toNum, type PlacesRow } from './places.js';

export interface IngestInput {
  crosswalkText: string;
  placesRows: Iterable<PlacesRow>;
  measureIds: readonly string[];
  datasetId: string;
  release: string;
  /**
   * Rows from an older PLACES release. Used only for (ZCTA, measure) pairs the primary release
   * lacks, e.g. PA and KY, which the 2025 release doesn't cover.
   */
  fallback?: { rows: Iterable<PlacesRow>; release: string };
  /** Defaults to now; injectable for tests. */
  finishedAt?: string;
}

export interface IngestSummary {
  placesRows: number;
  /** Rows kept (configured measures, crude prevalence, ZCTA in crosswalk). */
  measureRows: number;
  /** Rows skipped because the measure isn't configured or the row isn't crude prevalence. */
  skippedRows: number;
  zctas: number;
  hasPlaces: number;
  multiState: number;
  /** PLACES ZCTAs that aren't in the crosswalk (so have no state); their rows are not stored. */
  unmatchedZctas: string[];
  aggregates: number;
  /** Fallback rows read, and how many filled a gap (the rest duplicated primary values). */
  fallbackRows: number;
  fallbackMeasureRows: number;
  /** ZCTAs whose data comes only from the fallback release. */
  fallbackOnlyZctas: number;
}

interface ZctaPlaces {
  population: number | null;
  pop18plus: number | null;
  lat: number | null;
  lon: number | null;
}

/**
 * Loads the crosswalk + PLACES rows into the DB and recomputes the aggregates.
 * Network-free; runs in one transaction that replaces all previous ZCTA data, so re-runs are safe.
 */
export function runIngest(db: Db, input: IngestInput): IngestSummary {
  const crosswalk = parseCrosswalk(input.crosswalkText);
  const wanted = new Set(input.measureIds);

  const insertZcta = db.prepare(
    `INSERT INTO zcta (zcta, state_fips, state, county_fips, county_name, land_share, multi_state, has_places, population, pop18plus, lat, lon)
     VALUES (@zcta, @stateFips, @state, @countyFips, @countyName, @landShare, @multiState, @hasPlaces, @population, @pop18plus, @lat, @lon)`,
  );
  const insertMeasure = db.prepare(
    `INSERT INTO measure_value (zcta, measure_id, value, ci_low, ci_high, year, release)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );

  type MeasureRow = [string, string, number | null, number | null, number | null, number | null, string];

  const tx = db.transaction((): IngestSummary => {
    db.exec('DELETE FROM measure_value; DELETE FROM aggregate; DELETE FROM zcta;');

    let skippedRows = 0;
    const unmatched = new Set<string>();
    const places = new Map<string, ZctaPlaces>();
    const measures = new Map<string, MeasureRow>(); // key: `${zcta}|${measureId}`
    const primaryZctas = new Set<string>();

    /** Adds rows from one release; returns [rows read, rows added]. Existing pairs are kept. */
    const collect = (rows: Iterable<PlacesRow>, release: string): [number, number] => {
      let read = 0;
      let added = 0;
      for (const row of rows) {
        read++;
        const zcta = row.locationname?.trim();
        const measureId = row.measureid?.trim();
        if (!zcta || !measureId || !wanted.has(measureId)) {
          skippedRows++;
          continue;
        }
        if (row.datavaluetypeid !== undefined && row.datavaluetypeid !== 'CrdPrv') {
          skippedRows++;
          continue;
        }
        if (!crosswalk.has(zcta)) {
          unmatched.add(zcta);
          continue;
        }
        const key = `${zcta}|${measureId}`;
        if (measures.has(key)) continue;
        // Population/location come from the first release that has the ZCTA (primary wins).
        if (!places.has(zcta)) {
          const coords = row.geolocation?.coordinates; // GeoJSON order: [lon, lat]
          places.set(zcta, {
            population: toNum(row.totalpopulation),
            pop18plus: toNum(row.totalpop18plus),
            lon: toNum(coords?.[0]),
            lat: toNum(coords?.[1]),
          });
        }
        measures.set(key, [
          zcta,
          measureId,
          toNum(row.data_value),
          toNum(row.low_confidence_limit),
          toNum(row.high_confidence_limit),
          toNum(row.year),
          release,
        ]);
        added++;
      }
      return [read, added];
    };

    const [placesRows] = collect(input.placesRows, input.release);
    for (const z of places.keys()) primaryZctas.add(z);
    const [fallbackRows, fallbackMeasureRows] = input.fallback
      ? collect(input.fallback.rows, input.fallback.release)
      : [0, 0];
    const fallbackOnlyZctas = places.size - primaryZctas.size;

    let multiState = 0;
    for (const a of crosswalk.values()) {
      const p = places.get(a.zcta);
      if (a.multiState) multiState++;
      insertZcta.run({
        zcta: a.zcta,
        stateFips: a.stateFips,
        state: a.state,
        countyFips: a.countyFips,
        countyName: a.countyName,
        landShare: a.landShare,
        multiState: a.multiState ? 1 : 0,
        hasPlaces: p ? 1 : 0,
        population: p?.population ?? null,
        pop18plus: p?.pop18plus ?? null,
        lat: p?.lat ?? null,
        lon: p?.lon ?? null,
      });
    }
    let measureRows = 0;
    for (const m of measures.values()) {
      insertMeasure.run(...m);
      measureRows++;
    }

    const aggregates = computeAggregates(db);

    const release = input.fallback ? `${input.release} (gaps from ${input.fallback.release})` : input.release;
    db.prepare(
      'INSERT INTO ingest_run (dataset_id, release, rows, zctas, finished_at) VALUES (?, ?, ?, ?, ?)',
    ).run(input.datasetId, release, measureRows, places.size, input.finishedAt ?? new Date().toISOString());

    return {
      placesRows,
      measureRows,
      skippedRows,
      zctas: crosswalk.size,
      hasPlaces: places.size,
      multiState,
      unmatchedZctas: [...unmatched].sort(),
      aggregates,
      fallbackRows,
      fallbackMeasureRows,
      fallbackOnlyZctas,
    };
  });

  return tx();
}

/**
 * Recomputes state and US averages: the mean of ZCTA values weighted by adult (18+) population.
 * ZCTAs with a NULL value or a NULL/zero weight are excluded.
 * Note: ACCESS2 (no health insurance) covers ages 18-64 only, so weighting it by all adults 18+
 * is an approximation. `year` / `min_year` are the latest / earliest data year among the
 * contributing ZCTAs; they differ where fallback (older-release) values are mixed in.
 * Returns the number of aggregate rows written.
 */
export function computeAggregates(db: Db): number {
  db.exec('DELETE FROM aggregate');
  const base = `
    FROM measure_value m JOIN zcta z ON z.zcta = m.zcta
    WHERE m.value IS NOT NULL AND z.pop18plus IS NOT NULL AND z.pop18plus > 0`;
  const state = db
    .prepare(
      `INSERT INTO aggregate (scope, scope_id, measure_id, value, year, min_year, zcta_count, weight_total)
       SELECT 'state', z.state, m.measure_id,
              SUM(m.value * z.pop18plus) * 1.0 / SUM(z.pop18plus), MAX(m.year), MIN(m.year), COUNT(*), SUM(z.pop18plus)
       ${base}
       GROUP BY z.state, m.measure_id`,
    )
    .run();
  const us = db
    .prepare(
      `INSERT INTO aggregate (scope, scope_id, measure_id, value, year, min_year, zcta_count, weight_total)
       SELECT 'us', 'US', m.measure_id,
              SUM(m.value * z.pop18plus) * 1.0 / SUM(z.pop18plus), MAX(m.year), MIN(m.year), COUNT(*), SUM(z.pop18plus)
       ${base}
       GROUP BY m.measure_id`,
    )
    .run();
  return state.changes + us.changes;
}
