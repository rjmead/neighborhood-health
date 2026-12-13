# Neighborhood Health Snapshot

Enter a US ZIP code and get a one-page health profile of the area:

- **10 health measures** from CDC PLACES (diabetes, obesity, high blood pressure, depression,
  frequent mental distress, smoking, physical inactivity, no health insurance, annual checkup,
  food insecurity) for the ZIP, compared with the state and US averages, with neutral
  higher / similar / lower flags.
- **Access to care:** registered providers with a practice address in the ZIP (NPI Registry),
  in 5 groups: hospitals, mental health, primary care, dental, pharmacies & pharmacists.
- **Right now:** CDC's flu, COVID-19 and RSV activity level and trend for the ZIP's county,
  falling back to the state when CDC has no county value.
- **A plain-language summary.** Code computes every number and flag; the summary only explains
  them. It is validated (no invented numbers, no advice) and falls back to a rule-based template.
  The default summarizer is a free, offline fake; a live Claude Haiku mode exists but is off.

A local side project and portfolio piece. Not medical advice, and not for clinical, insurance or
policy decisions. Status: **MVP complete** (Phases 0–6); planning docs are in [`.claude/`](#planning-docs).

## Requirements

- Node.js **22 or newer** (developed on Node 24) and npm.
- About **200 MB** of disk for `data/` (raw downloads ~160 MB + SQLite DB ~30 MB).
- Internet access for the first ingest and for live NPI / CDC lookups. No API keys are needed.

## Setup

```sh
npm install          # installs both workspaces (server, web); better-sqlite3 uses a prebuilt binary
npm run ingest       # one time: downloads the data and builds data/health.db
npm run dev          # http://localhost:5400
```

`npm run ingest` downloads the Census ZCTA→county crosswalk (~7 MB) and the 10 configured
measures from two CDC PLACES releases (2025, plus 2024 to fill gaps; 13 pages of 50,000 rows,
~150 MB in all). Expect **about 3–5 minutes** on a typical connection (one 13 MB page took ~12 s
when measured). The raw pages are kept in `data/raw/`, so re-running `npm run ingest` reuses them
and only rebuilds the DB (safe to re-run; it replaces the data in one transaction).
Result: 33,791 ZCTAs, 32,520 with PLACES data.

Before the first ingest the server still starts: `GET /api/health` reports `db.ready: false`, the
snapshot routes answer **503** with "run `npm run ingest`", and the web page shows that message.

`.env` is optional. Copy `.env.example` to `.env` to change settings; the defaults are fake LLM
mode and API port 5401.

## Deploying to Vercel

`vercel.json` sets this up; pushing to the connected branch is enough.

- **Project settings:** Root Directory must be the repo root (empty). No environment variables are needed.
- **Build:** runs the ingest (downloads ~160 MB every deploy), deletes `data/raw` so it isn't
  bundled with the function, then builds. Because of that delete, don't run `vercel build` locally
  unless you don't mind downloading the raw files again.
- **API:** `api/index.js` serves every `/api/*` route with the same Fastify app, with
  `data/health.db` bundled. `/zip/*` is rewritten to `index.html`.
- **Writes are temporary:** each instance copies the DB to `/tmp`, so the NPI / CDC / summary
  cache and the `llm_call` log are lost when the instance is recycled.
- **Data updates** only happen when you redeploy.
- Leave `LLM_MODE` unset: the site is public, and live mode costs money per uncached ZIP.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | API server (`tsx watch`, port **5401**) + Vite web app (port **5400**, proxies `/api` to the API). Open http://localhost:5400 |
| `npm test` | Vitest for both workspaces. Offline: the server suite blocks real network access in its setup file |
| `npm run typecheck` | `tsc` for server, web and `scripts/` |
| `npm run build` | Server → `server/dist/`, web → `web/dist/` |
| `npm start -w server` | Runs the built server (`node server/dist/index.js`) |
| `npm run ingest` | Builds `data/health.db` from CDC PLACES + the Census crosswalk (`-- --refresh` re-downloads the PLACES pages) |
| `npm run refresh` | Maintenance: checks CDC's catalog for a newer PLACES release (reports only), re-downloads the pinned release(s), re-ingests, deletes expired cache entries |
| `npm run refresh -- --check` | Only reports: catalog check, cache size/expired entries, last ingest. Changes nothing |
| `npm run eval` | AI-summary eval over 15 ZIPs, fake provider, offline and free (`-- --live` = real model; see below) |
| `npm run try:npi <zip>` | Prints live NPI provider counts for a ZIP (`--fresh` skips the cache) |
| `npm run try:resp <zip>` | Prints live CDC flu/COVID/RSV activity for a ZIP's county (`--fresh` skips the cache) |
| `npm run capture-fixtures` | Re-captures the real API responses in `server/test/fixtures/` (overwrites them; `-- --out <dir>` writes elsewhere) |
| `npm run eval:capture -w server` | Re-captures the eval facts in `server/test/fixtures/eval/` from the real DB + live sources |

**Ports.** The API reads **`API_PORT`** (default 5401), not `PORT`: preview tools often set `PORT`
for the web app, which would put both on the same port. `vite.config.ts` proxies `/api` to
`API_PORT` too, so set it for both (`API_PORT=5501 npm run dev`). The web dev server is fixed to
5400 (`strictPort`), and Vite refuses to start a second dev server for the same project. `HOST`
(default `127.0.0.1`) sets the API's bind address.

## API

All responses are JSON.

| Route | Status codes |
|---|---|
| `GET /api/health` | **200** `{ ok, db: { ok, ready, message? }, ingest, zctas: { total, withPlaces }, cache: { entries } }`. `ready: false` (with a "run `npm run ingest`" message) before the first ingest. **503** if the DB can't be queried |
| `GET /api/snapshot/:zip` | **200** the facts JSON (measures, providers, respiratory, age caveat, caveats, sources, template summary). **400** `{status:"invalid"}` unless exactly 5 digits. **404** `{status:"no_zcta", zip, message}` for a ZIP with no Census ZCTA (PO-box-only ZIPs such as 48106, or nonexistent ZIPs such as 00000/99999). **503** `{status:"not_ingested", message}` before the first ingest |
| `GET /api/snapshot/:zip/summary` | **200** `{ status:"ok", zip, summary, cached }`; `summary.source` is `"ai"` or `"template"` (fallback, with `fallbackReason`). Same 400 / 404 / 503 as above |

A ZCTA without PLACES data (e.g. Puerto Rico, 00601) returns 200 with
`measuresStatus: "unavailable"`; providers and respiratory still load. If NPI or CDC fails, that
section is `{ status: "unavailable", error }` and the rest of the snapshot is still returned.

Timing (built server, measured 2026-12-01): cached snapshots 2–25 ms; uncached (live NPI + CDC
lookups) median 0.6 s, max 1.3 s over 18 ZIPs. NPI results are cached 7 days, CDC respiratory
data 1 day, AI summaries 7 days (all in the `cache` table of `data/health.db`).

## Configuration

| File | Contents |
|---|---|
| `config/sources.json` | User-Agent, request timeout; the **pinned PLACES release** (`places.datasetId`/`release`/`name`) and its gap-filling `places.fallback`; NPI and CDC respiratory endpoints and cache TTLs; the crosswalk URL; the flag rules (`flags`: 2-point threshold, small-state rule, age-caveat measures) |
| `config/measures.json` | The 10 PLACES measures: id, label, group, and whether higher is worse or better (wording only) |
| `config/taxonomy-groups.json` | Provider groups: NPI `taxonomy_description` search terms and the taxonomy-code prefixes that classify a provider (by its primary taxonomy) |
| `.env` | `LLM_MODE`, `ANTHROPIC_API_KEY`, `LLM_MODEL`, `LLM_EFFORT`, `LLM_MAX_TOKENS`, `API_PORT` (see `.env.example`). Gitignored |

### Moving to a new PLACES release

CDC publishes PLACES yearly. `npm run refresh -- --check` searches the data.cdc.gov catalog
(Socrata) for "PLACES: Local Data for Better Health, ZCTA Data, &lt;year&gt; release" datasets and
reports any release newer than the pinned one. It never switches on its own, because a new
release can change which states and measures are covered. To switch:

1. In `config/sources.json`, set `places.datasetId`, `places.release` and `places.name` to the new
   dataset, and point `places.fallback` at the previous primary release (today: primary 2025
   `qnzd-25i4`, fallback 2024 `4r2x-hcfq`).
2. Run `npm run refresh` (or `npm run ingest`) and read the ingest summary: check which states
   are filled from the fallback and whether the US averages moved.
3. Re-run `npm test` (the fixture-based tests don't depend on the release) and `npm run eval`.

## AI summary: fake and live modes

- **Fake (default, `LLM_MODE=fake`):** a deterministic offline summarizer. No network, no cost.
  Tests, the eval and the dev server all use it.
- **Live (`LLM_MODE=live`):** Claude Haiku (`claude-haiku-5-5`, effort `low`, max 2,000 output
  tokens; override with `LLM_MODEL`, `LLM_EFFORT`, `LLM_MAX_TOKENS`). Put a real
  `ANTHROPIC_API_KEY` in `.env`. The server **refuses to start** in live mode if the key is
  missing or is the `sk-ant-fake…` placeholder from `.env.example`; the key is never logged.
- **Never enable live mode without a deliberate decision:** it sends the facts JSON (no personal
  data) to the Anthropic API and costs money. About one call per uncached ZIP; summaries are
  cached per ZIP + data + prompt version. Estimated cost: ≈ $0.0005 per summary, and the live
  eval (`npm run eval -- --live`, 14 billed ZIPs) ≈ $0.007 typical, ≤ $0.035 worst case.

Either way, every output is checked: every number must appear in the facts JSON, banned phrases
(advice, causes such as "because"), ≤ 120 words, ≤ 3 highlights. A failure is retried once with
the errors, then the template summary is used. Each attempt is logged in the `llm_call` table.

## Data sources and caveats

| Source | Used for |
|---|---|
| [CDC PLACES: ZCTA Data, 2025 release](https://data.cdc.gov/d/qnzd-25i4) (+ [2024 release](https://data.cdc.gov/d/4r2x-hcfq) for gaps) | Health measures, population, state/US averages |
| [Census 2020 ZCTA to County Relationship File](https://www2.census.gov/geo/docs/maps-data/data/rel2020/zcta520/tab20_zcta520_county20_natl.txt) | ZIP → state and main county |
| [NPPES NPI Registry API](https://npiregistry.cms.hhs.gov/api-page) | Provider counts |
| [CDC NSSP Emergency Department Visit Trajectories](https://data.cdc.gov/d/rdmq-nq56) | Flu, COVID-19, RSV level and trend |

Caveats (also shown in the app):

- **Modeled, crude estimates.** PLACES values are model-based small-area estimates of crude
  prevalence among adults, with 95% confidence intervals. They are **not age-adjusted**, so a
  young area (a college town, a military post) can look healthier for age reasons alone; the app
  shows an age caveat when blood pressure, diabetes and checkups are all lower than the state.
  A measure is flagged higher/lower only if its CI excludes the average **and** the gap is ≥ 2 points.
- **State and US averages are ours:** adult-population-weighted means of ZIP-level estimates,
  not CDC's official rates (within ~2 points of BRFSS).
- **Data lag:** the 2025 release mostly reflects 2023 survey data (blood pressure is surveyed
  every other year, so some values are 2021).
- **ZCTA ≠ ZIP.** The app uses Census ZIP Code Tabulation Areas. PO-box-only and single-building
  ZIPs have no ZCTA and get a "no neighborhood data" message. A ZCTA that crosses a state line is
  assigned to the state with most of its land (e.g. 42223 Fort Campbell → TN).
- **PA and KY come from the 2024 release** (2022 data; 2021 for blood pressure), because the
  2025 release has no values for them. The page labels those years.
- **CDC gaps:** food insecurity (FOODINSECU) is missing for CO, OR, PA and SD, so some state
  averages are hidden and the US average covers fewer states. Puerto Rico and the island areas
  have no PLACES data. CDC NSSP has no respiratory rows for Puerto Rico, so
  that section shows "unavailable" there. (CDC returns `fips` as a number, e.g. `2000` for Alaska;
  the app pads it back to 5 digits, which fixed AL, AK, AZ, AR, CA, CO and CT in Phase 6.)
- **Provider counts are registrations, not capacity.** Only practice (LOCATION) addresses count;
  each provider is classified by its primary taxonomy. One NPI search returns at most ~1,200
  results, so a group that hits the cap is shown as "N+". Specialists are not counted.
- **Respiratory data:** county-level (via CDC's Health Service Areas) where CDC has it; otherwise
  the state value, labeled "statewide". About a quarter of counties (including New York County and
  Philadelphia) have no county value. Levels and trends are CDC's labels, not case counts.

## Project layout

```
config/                  sources.json, measures.json, taxonomy-groups.json
data/                    SQLite DB + raw downloads (gitignored; rebuilt by npm run ingest)
scripts/
  capture-fixtures.ts    re-captures the API fixtures used by the tests
server/
  src/
    index.ts             entry point: loads .env, picks the LLM provider, starts Fastify
    api.ts               routes (/api/health, /api/snapshot/:zip, /api/snapshot/:zip/summary)
    db.ts, paths.ts, config.ts, http.ts
    ingest/              crosswalk + PLACES parsing, aggregates, the ingest/refresh CLIs, release detection
    sources/             npi.ts, respiratory.ts, cache.ts
    snapshot/            facts JSON builder, flag rules, shared types (also used by the web app)
    summary/             template summary, prompt, validator, fake/Anthropic providers, summarizer
    eval/                AI-summary eval (npm run eval) and its ZIP list
    cli/                 try:npi / try:resp
  test/                  Vitest suites, fixtures (captured API responses), offline network guard
web/
  src/                   React app: router, API client, page and section components, formatting
.claude/                 planning docs, screenshots
```

## Planning docs

- [`.claude/01-scope-overview.md`](.claude/01-scope-overview.md): scope, data sources, MVP success criteria.
- [`.claude/02-implementation-plan.md`](.claude/02-implementation-plan.md): phases 0–6 with notes on every decision and quirk, and the post-MVP backlog.
- [`.claude/03-respiratory-data-decision.md`](.claude/03-respiratory-data-decision.md): why CDC NSSP replaced Delphi FluView.
