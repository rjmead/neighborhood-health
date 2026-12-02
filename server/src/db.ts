import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { defaultDbPath } from './paths.js';

export type Db = Database.Database;

const SCHEMA = `
-- Every ZCTA in the Census crosswalk. PLACES columns are NULL when CDC has no data for it.
CREATE TABLE IF NOT EXISTS zcta (
  zcta        TEXT PRIMARY KEY,
  state_fips  TEXT NOT NULL,
  state       TEXT NOT NULL,          -- USPS abbreviation, e.g. MI
  county_fips TEXT NOT NULL,          -- main county (most land, within the assigned state), e.g. 26161
  county_name TEXT NOT NULL,          -- e.g. Washtenaw County
  land_share  REAL NOT NULL,          -- share of the ZCTA's land in the assigned state (1 = all)
  multi_state INTEGER NOT NULL,       -- 1 if the ZCTA has land in more than one state
  has_places  INTEGER NOT NULL DEFAULT 0,
  population  INTEGER,
  pop18plus   INTEGER,
  lat         REAL,
  lon         REAL
);

CREATE TABLE IF NOT EXISTS measure_value (
  zcta       TEXT NOT NULL,
  measure_id TEXT NOT NULL,
  value      REAL,
  ci_low     REAL,
  ci_high    REAL,
  year       INTEGER,
  release    TEXT NOT NULL,           -- PLACES release the value came from, e.g. '2025' or '2024' (fallback)
  PRIMARY KEY (zcta, measure_id)
);

-- Population-weighted (adults 18+) means across ZCTAs.
CREATE TABLE IF NOT EXISTS aggregate (
  scope        TEXT NOT NULL CHECK (scope IN ('state', 'us')),
  scope_id     TEXT NOT NULL,         -- USPS state abbreviation, or 'US'
  measure_id   TEXT NOT NULL,
  value        REAL NOT NULL,
  year         INTEGER,               -- latest data year among contributing ZCTAs
  min_year     INTEGER,               -- earliest; differs from year when fallback values are mixed in
  zcta_count   INTEGER NOT NULL,
  weight_total INTEGER NOT NULL,
  PRIMARY KEY (scope, scope_id, measure_id)
);

-- Responses from on-demand sources (NPI, CDC respiratory trends). Not touched by the ingest.
CREATE TABLE IF NOT EXISTS cache (
  key         TEXT PRIMARY KEY,
  json        TEXT NOT NULL,
  fetched_at  INTEGER NOT NULL,       -- epoch milliseconds
  ttl_seconds INTEGER NOT NULL
);

-- One row per AI summary attempt, plus one 'fallback' row when the template was used instead.
CREATE TABLE IF NOT EXISTS llm_call (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  at             TEXT NOT NULL,       -- ISO time the attempt started
  zip            TEXT NOT NULL,
  mode           TEXT NOT NULL CHECK (mode IN ('fake', 'live')),
  model          TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  attempt        INTEGER NOT NULL,    -- 1 or 2; on a 'fallback' row, the number of attempts made
  input_tokens   INTEGER,
  output_tokens  INTEGER,
  latency_ms     INTEGER,
  outcome        TEXT NOT NULL CHECK (outcome IN ('pass', 'invalid', 'refusal', 'error', 'fallback')),
  reasons        TEXT                 -- JSON array of failure reasons, NULL on 'pass'
);
CREATE INDEX IF NOT EXISTS llm_call_zip ON llm_call (zip, at);

CREATE TABLE IF NOT EXISTS ingest_run (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  dataset_id  TEXT NOT NULL,
  release     TEXT NOT NULL,
  rows        INTEGER NOT NULL,
  zctas       INTEGER NOT NULL,
  finished_at TEXT NOT NULL
);
`;

/** Columns added after the first schema. If an older DB lacks them, drop the data tables:
 *  everything in them is rebuilt by `npm run ingest`. */
const REQUIRED_COLUMNS: Record<string, string[]> = {
  zcta: ['county_fips'],
  measure_value: ['release'],
  aggregate: ['min_year'],
};

export function migrate(db: Db): void {
  for (const [table, cols] of Object.entries(REQUIRED_COLUMNS)) {
    const existing = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
    if (existing.length > 0 && cols.some((c) => !existing.includes(c))) {
      db.exec(`DROP TABLE ${table}`);
    }
  }
  db.exec(SCHEMA);
}

/** Opens (creating if needed) the SQLite DB and applies the schema. Pass ':memory:' for tests. */
export function openDb(file: string = defaultDbPath): Db {
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  if (file !== ':memory:') db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  migrate(db);
  return db;
}
