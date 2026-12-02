import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SummaryInput } from '../snapshot/types.js';

/** One captured eval case (server/test/fixtures/eval/<zip>.json). */
export type EvalFixture =
  | { zip: string; capturedAt: string; status: 'ok'; facts: SummaryInput }
  | { zip: string; capturedAt: string; status: 'no_zcta'; message: string };

export const evalFixtureDir = fileURLToPath(new URL('../../test/fixtures/eval/', import.meta.url));

export function loadEvalFixture(zip: string): EvalFixture {
  return JSON.parse(readFileSync(path.join(evalFixtureDir, `${zip}.json`), 'utf8')) as EvalFixture;
}
