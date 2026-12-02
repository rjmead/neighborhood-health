import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { loadMeasures, loadSources, type MeasureConfig, type SourcesConfig } from './config.js';
import type { Db } from './db.js';
import type { FetchOptions } from './http.js';
import { buildSnapshot, type SnapshotDeps } from './snapshot/build.js';
import { Cache } from './sources/cache.js';
import { Summarizer } from './summary/ai.js';
import { FakeProvider, type LlmProvider } from './summary/llm.js';

export interface AppDeps {
  db: Db;
  sources?: SourcesConfig;
  measures?: MeasureConfig[];
  cache?: Cache;
  /** Injectable for tests (fake NPI / CDC responses). */
  fetchJson?: <T>(url: string, opts: FetchOptions) => Promise<T>;
  /** Overrides for the snapshot builder (tests). */
  snapshot?: Pick<SnapshotDeps, 'getProviders' | 'getRespiratory' | 'now'>;
  /** AI summary provider; defaults to the offline FakeProvider (index.ts picks it from LLM_MODE). */
  llm?: LlmProvider;
}

/** Returned (HTTP 503) by the snapshot routes while the DB has no ZCTAs, e.g. on a fresh clone. */
export const NOT_INGESTED_MESSAGE =
  'The health database is empty: run `npm run ingest` once (it downloads CDC PLACES and the Census crosswalk, ' +
  'about 160 MB, and takes a few minutes), then try again.';

/** True once `npm run ingest` has loaded the ZCTA table. */
export function isIngested(db: Db): boolean {
  return (db.prepare('SELECT EXISTS (SELECT 1 FROM zcta) AS n').get() as { n: number }).n === 1;
}

/** Builds the Fastify app with all routes registered. Does not start listening. */
export function buildApp(deps: AppDeps, opts: FastifyServerOptions = {}): FastifyInstance {
  const app = Fastify(opts);
  const { db } = deps;
  const sources = deps.sources ?? loadSources();
  const measures = deps.measures ?? loadMeasures();
  const cache = deps.cache ?? new Cache(db);
  const summarizer = new Summarizer({
    db,
    cache,
    provider: deps.llm ?? new FakeProvider(),
    log: (msg, data) => app.log.info(data, msg),
  });

  app.get('/api/health', async (_req, reply) => {
    try {
      const latest = db
        .prepare('SELECT dataset_id, release, rows, zctas, finished_at FROM ingest_run ORDER BY id DESC LIMIT 1')
        .get() as { dataset_id: string; release: string; rows: number; zctas: number; finished_at: string } | undefined;
      const z = db
        .prepare('SELECT COUNT(*) AS total, COALESCE(SUM(has_places), 0) AS withPlaces FROM zcta')
        .get() as { total: number; withPlaces: number };
      const cacheEntries = (db.prepare('SELECT COUNT(*) AS n FROM cache').get() as { n: number }).n;
      const ready = z.total > 0;
      return {
        ok: true,
        db: { ok: true, ready, ...(ready ? {} : { message: NOT_INGESTED_MESSAGE }) },
        ingest: latest
          ? { datasetId: latest.dataset_id, release: latest.release, rows: latest.rows, zctas: latest.zctas, finishedAt: latest.finished_at }
          : null,
        zctas: { total: z.total, withPlaces: z.withPlaces },
        cache: { entries: cacheEntries },
      };
    } catch (err) {
      return reply.code(503).send({ ok: false, db: { ok: false, error: err instanceof Error ? err.message : String(err) } });
    }
  });

  const snapshot = (zip: string) =>
    buildSnapshot(zip, { db, sources, measures, cache, fetchJson: deps.fetchJson, ...deps.snapshot });

  // Before the first ingest every ZIP would look like "no ZCTA"; say what is actually wrong instead.
  // Checked per request (one indexed lookup), so running the ingest needs no server restart.
  app.addHook('preHandler', async (req, reply) => {
    if (req.routeOptions.url?.startsWith('/api/snapshot/') && !isIngested(db)) {
      return reply.code(503).send({ status: 'not_ingested', message: NOT_INGESTED_MESSAGE });
    }
  });

  // Fast: always carries the template summary. The page swaps in the AI summary from the route below.
  app.get<{ Params: { zip: string } }>('/api/snapshot/:zip', async (req, reply) => {
    const result = await snapshot(req.params.zip);
    if (result.status === 'invalid') return reply.code(400).send(result);
    if (result.status === 'no_zcta') return reply.code(404).send(result);
    return result.facts;
  });

  // The validated AI summary, or the template fallback (summary.source says which).
  // The snapshot's external sources are cached, so rebuilding the facts here is cheap.
  app.get<{ Params: { zip: string } }>('/api/snapshot/:zip/summary', async (req, reply) => {
    const result = await snapshot(req.params.zip);
    if (result.status === 'invalid') return reply.code(400).send(result);
    if (result.status === 'no_zcta') return reply.code(404).send(result);
    const { summary: _template, ...facts } = result.facts;
    const { summary, fromCache } = await summarizer.summarize(facts);
    return { status: 'ok', zip: facts.zip, summary, cached: fromCache };
  });

  return app;
}
