/**
 * CLI: download (or reuse cached) crosswalk + PLACES pages, then load them into the SQLite DB.
 *   npm run ingest              # reuse cached raw files in data/raw/
 *   npm run ingest -- --refresh # re-download PLACES pages
 */
import { openDb } from '../db.js';
import { defaultDbPath } from '../paths.js';
import { ingestFromSources, printIngestReport } from './pipeline.js';

const db = openDb(defaultDbPath);
const result = await ingestFromSources(db, { refresh: process.argv.includes('--refresh') });
printIngestReport(db, result);
console.log(`DB: ${defaultDbPath}`);
db.close();
