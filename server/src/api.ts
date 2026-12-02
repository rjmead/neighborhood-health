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
      return {
        ok: true,
        db: { ok: true },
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
