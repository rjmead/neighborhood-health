import { readFileSync } from 'node:fs';
import path from 'node:path';
import { configDir } from './paths.js';

export interface MeasureConfig {
  measureid: string;
  label: string;
  group: string;
  higherMeans: 'worse' | 'better';
}

export interface SourcesConfig {
  userAgent: string;
  requestTimeoutMs: number;
  places: {
    name: string;
    baseUrl: string;
    datasetId: string;
    release: string;
    pageSize: number;
    fallback?: { name: string; datasetId: string; release: string };
  };
  npi: { name: string; baseUrl: string; pageLimit: number; cacheTtlSeconds: number };
  respiratory: { name: string; baseUrl: string; datasetId: string; cacheTtlSeconds: number };
  crosswalk: { name: string; url: string };
  flags: FlagConfig;
}

export interface FlagConfig {
  /** Minimum |ZIP - average| (percentage points) for a higher/lower flag. */
  thresholdPercentagePoints: number;
  /** Hide a state average built from fewer ZCTAs than this... */
  minStateZctas: number;
  /** ...or from less than this share of the state's ZCTAs with PLACES data. */
  minStateCoverage: number;
  /** MVP age heuristic: on when at least `minLower` of `measureIds` are flagged lower. */
  ageCaveat: { measureIds: string[]; minLower: number };
}

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(path.join(configDir, file), 'utf8')) as T;
}

export function loadMeasures(): MeasureConfig[] {
  return readJson<{ measures: MeasureConfig[] }>('measures.json').measures;
}

export function loadSources(): SourcesConfig {
  return readJson<SourcesConfig>('sources.json');
}
