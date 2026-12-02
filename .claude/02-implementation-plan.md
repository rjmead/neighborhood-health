# Neighborhood Health Snapshot — Implementation Plan

Status: **Draft for review** · Created 2026-12-01
Scope: [`01-scope-overview.md`](01-scope-overview.md) (approved)

Each phase ends with something that runs and is tested. A phase starts only when the
previous phase's exit criteria pass. Sizes are rough (S ≈ an evening, M ≈ a weekend day,
L ≈ a weekend).

```
P0 Setup & fixtures ─► P1 PLACES ingest ─► P3 Snapshot API ─► P4 Web UI ─► P5 AI summary ─► P6 Hardening = MVP
                       P2 NPI + NSSP   ──┘
```
P1 and P2 don't depend on each other and can be built in either order.

---

## Proposed layout

```
neighborhood-health/
├── .claude/                 planning docs (this folder)
├── config/
│   ├── measures.json        the 10 measures, labels, "higher means"
│   ├── taxonomy-groups.json NPI search terms + taxonomy codes → 5 provider groups
│   └── sources.json         dataset IDs, URLs, cache TTLs
├── data/                    SQLite DB + raw downloads (gitignored)
├── server/
│   ├── src/
│   │   ├── ingest/          PLACES + crosswalk loaders, aggregates
│   │   ├── sources/         npi.ts, respiratory.ts, cache.ts
│   │   ├── snapshot/        facts builder, flag rules, ZIP validation
│   │   ├── summary/         llm provider (fake | anthropic), prompt, validator, template
│   │   └── api.ts           HTTP routes
│   └── test/
│       ├── fixtures/        captured API responses
│       └── evals/           AI summary eval set
├── web/                     React + Vite
└── package.json             npm workspaces (server, web)
```

---

## Phase 0 — Setup & fixtures (S)

**Goal:** an empty project that builds and tests, plus captured real API responses so
later phases can be built offline.

Tasks
- npm workspaces: `server` (Node + TS, Fastify, better-sqlite3, Vitest) and `web` (Vite + React + TS).
- `.gitignore` (data/, .env, node_modules), `.env.example` (`LLM_MODE=fake`, `ANTHROPIC_API_KEY=`).
- `config/measures.json` (from overview §12), `config/sources.json`.
- `scripts/capture-fixtures.ts`: saves sample responses for 5 ZIPs (urban, rural, college
  town, a cross-state ZCTA, a non-ZCTA ZIP) from PLACES, NPI, FluView, plus the crosswalk head.
- `git init`.

Exit criteria
- `npm test` passes (a smoke test); `npm run dev` serves a placeholder page.
- Fixtures exist for all 5 test ZIPs.

---

## Phase 1 — PLACES ingest & aggregates (M)

**Goal:** all ZCTA health data stored locally, with state and US averages precomputed.

Tasks
- Download the crosswalk; assign each ZCTA to **one** state (the state with the largest
  land-area overlap, for ZCTAs that cross state lines).
- Page through PLACES `qnzd-25i4` (≈1.17M rows, 50k/page). Store **only the 10 configured
  measures** plus population. Keep the raw pages in `data/raw/` for re-runs.
- Tables: `zcta(zcta, state, population, lat, lon)`,
  `measure_value(zcta, measure_id, value, ci_low, ci_high, year)`,
  `aggregate(scope, scope_id, measure_id, value, year)` (scope = state | us),
  `ingest_run(dataset_id, release, rows, finished_at)`.
- Aggregates: **population-weighted** mean across ZCTAs (adults 18+ as the weight).
- `npm run ingest` is safe to re-run (it replaces data inside a transaction).

Tests
- Weighted-mean math on a tiny synthetic dataset.
- Cross-state ZCTA assignment.

Exit criteria
- Around 32k ZCTAs loaded; every ZCTA has a state.
- Spot-check 3 ZIPs against CDC's own PLACES site: values match.
- The US average for each measure is close to CDC's published national crude figure
  (within ~1 point; ours is an approximation, which is documented).

**Phase 1 notes (2026-12-01)**
- **PA and KY are filled from the 2024 release.** The 2025 release (`qnzd-25i4`) has none of the
  10 measures for PA and KY ZCTAs, so the ingest also loads the 2024 release (`4r2x-hcfq`,
  `places.fallback` in `config/sources.json`). A 2024 value is used only where the 2025
  release has no value for that ZCTA and measure. `measure_value.release` records which
  release each value came from, and `aggregate.min_year`/`year` give the data-year range.
  Result: 32,520 ZCTAs have data (2,537 only from 2024; PA 1,787/1,833, KY 752/779); 28,074
  values filled. The UI must label 2024-release values with their data year (2022, or
  **2021 for BPHIGH**, which CDC only surveys every other year). Spot-check of 19102
  (Philadelphia) matches the 2024 API exactly.
- Phase 3 should still hide a state average with a very small `zcta_count`.
- **FOODINSECU** is still missing for **CO, OR, PA and SD** in both releases (29,475 ZCTAs have
  it). The US FOODINSECU average therefore covers fewer states than the other measures.
- PR and the island areas are in the crosswalk but have no PLACES rows.
- **US averages vs. BRFSS 2023** (measured before the 2024 fallback; with it the US values
  move by at most 0.2 points) (`dttw-5yxu`, crude, Overall). Ours − BRFSS state values
  weighted by our adult counts (same 48 states + DC): DIABETES 0.0, OBESITY +0.6, BPHIGH −0.3,
  DEPRESSION +1.7, MHLTH +1.3, CSMOKING +1.7, LPA +0.8, ACCESS2 +0.2, CHECKUP −1.0. Three
  measures are 1.3–1.7 points off: PLACES values are model-based small-area estimates, not
  direct survey estimates, and ACCESS2 (ages 18–64) is weighted by all adults. Treat the US
  figure as "average across ZIP-level estimates", not CDC's official national rate.
  No public national comparator for FOODINSECU was found.

---

## Phase 2 — Live sources: NPI + CDC respiratory trends with cache (M)

**Goal:** normalized, cached access to the two on-demand sources.

Tasks
- **ZIP → county (Phase 1 addition):** store each ZCTA's main county on `zcta`
  (`county_fips`, `county_name`: the county with the largest land share, from the crosswalk
  already parsed in Phase 1). Re-run the ingest. Test with 42223 and a single-county ZIP.
- `cache.ts`: SQLite table `cache(key, json, fetched_at, ttl)`, plus a polite fetch wrapper
  (timeout, 1 retry, User-Agent, at most N concurrent requests).
- `npi.ts`: query by `postal_code` (5-digit; NPI also matches ZIP+4 prefixes). Count
  providers by group using the **LOCATION** address only. Page at 200/request up to the
  API's cap, then report "N+". TTL 7 days.
- `config/taxonomy-groups.json`: map NPI taxonomy codes/descriptions → Primary care,
  Specialists, Mental health, Dental, Pharmacy, Hospital / facility. Unknown → "Other".
- `respiratory.ts` (decision: [`03-respiratory-data-decision.md`](03-respiratory-data-decision.md)):
  CDC NSSP trajectories, `data.cdc.gov` dataset `rdmq-nq56` (Socrata, no key). For the latest
  `week_end`, fetch the row for the ZIP's `fips` (county), the state row
  (`trend_source='State'`) and the US row. For each of flu, COVID and RSV return
  `{ level, trend }` from `ed_flu_level`/`ed_trends_influenza` etc., plus `scope`
  ("county" | "state"), `weekEnd` and the HSA name. If the county shows "Data Unavailable" or
  "Limited Data", use the state row and set `scope: "state"`. TTL 1 day (data updates weekly).
- Update `config/sources.json` (replace the `fluview` block) and re-capture fixtures for the
  5 test ZIPs; remove the FluView fixtures.

Tests
- Run against fixtures: NPI grouping and paging cap, county assignment, respiratory county →
  state fallback (10025 and 19102 have no county data), cache hit/miss/expiry.

Exit criteria
- `npm run try:npi 48104` and `npm run try:resp 48104` print sensible live output.
- All tests pass offline.

**Phase 2 notes (2026-12-01)**
- **NPI search:** the API silently treats any `skip` above 1000 as 1000, so one search tops
  out at ~1,200 results. `npi.ts` therefore runs one `taxonomy_description` search per term in
  `config/taxonomy-groups.json` (16 terms), dedupes by NPI number, keeps only providers whose
  **practice (LOCATION)** address is in the ZIP, and classifies each by its **primary** taxonomy
  code. A group is flagged `capped` ("N+") if any of its searches hit the cap.
- **Specialists dropped:** counting them would need dozens of searches per ZIP. The page shows
  5 groups: Hospitals, Mental health, Primary care, Dental, Pharmacies & pharmacists.
- **Hospitals count organizations only:** a few individuals register with a hospital code.
- **Counts are registrations, not capacity.** E.g. 48104 shows 845 mental-health providers:
  mostly clinical social workers and psychologists (many register a private practice as an
  organization too). The UI should say "registered providers with a practice address here".
- **Speed:** uncached 0.5–1 s (16–23 requests, 4 at a time); cached instantly. TTL 7 days.
- **Respiratory:** `respiratory.ts` makes one request per county (county + state + US rows),
  falls back to the state **per illness**, and caches 1 day. Live check (week ending
  2026-11-21): 48104 and 42223 county-level; 59317 flu county-level, COVID/RSV state;
  10025 and 19102 state fallback. Note: when the scope is "state" the HSA name doesn't apply.
- **ZIP → county:** `zcta.county_fips`/`county_name` = the county with the most land inside the
  assigned state (42223 → Montgomery County, TN).
- Manual checks: `npm run try:npi <zip>` / `npm run try:resp <zip>` (add `--fresh` to skip cache).

---

## Phase 3 — Snapshot builder & API (M)

**Goal:** one endpoint that returns the complete **facts JSON**. No AI or UI yet.

Tasks
- ZIP validation: 5 digits → ZCTA lookup → `not_found` / `no_zcta` (PO box etc.) with a
  helpful message.
- Flag rule per measure: `higher` / `lower` only if the ZIP's confidence interval does not
  include the state average **and** the gap is ≥ 2 percentage points; otherwise `similar`.
  The threshold lives in config.
- "Age caveat" flag: on when the ZIP's results look unusual for age reasons (MVP heuristic:
  ≥ 3 age-linked measures lower than the state). Revisit when median age is available.
- Assemble the facts JSON (shape in overview §8) with `sources[]` (name, year, URL).
- `GET /api/snapshot/:zip` → facts JSON; `GET /api/health` → DB + ingest status.
- Partial results: if NPI or the respiratory source fails, return the rest with that section marked
  `unavailable`.

Tests
- Flag rule edge cases; each of the 5 fixture ZIPs → a stable snapshot (snapshot tests).

Exit criteria
- curl the endpoint for the 5 test ZIPs: correct JSON, < 2 s cached.

**Phase 3 notes (2026-12-01)**
- **Code:** `server/src/snapshot/` (`flags.ts` pure rules, `build.ts` DB queries + assembly,
  `types.ts` the facts JSON type `SnapshotFacts`). `buildApp({ db, sources?, measures?, cache?,
  fetchJson?, snapshot? })`; `index.ts` opens `data/health.db`. NPI and respiratory start before
  the DB work and are awaited with `Promise.allSettled`.
- **Statuses:** 400 `{status:"invalid"}` (anything but 5 digits; ZIP+4 is rejected);
  404 `{status:"no_zcta", zip, message}` for any 5-digit ZIP not in `zcta` (PO boxes such as
  48106, and nonexistent ZIPs: the DB can't tell them apart). A ZCTA without PLACES data
  (`has_places=0`, e.g. PR 00601) returns 200 with `measuresStatus:"unavailable"`, a
  `measuresNote`, every measure `zip:null, flag:null`; providers and respiratory still load.
- **Flag rule:** values and averages are rounded to 1 decimal first; `higher`/`lower` needs the
  CI to exclude the average **and** |difference| ≥ `flags.thresholdPercentagePoints` (2, with a
  float epsilon so exactly 2.0 counts). A missing CI bound means only the gap decides. No ZIP
  value → `flag:null, comparedTo:null`.
- **Small-state rule** (`flags.minStateZctas` 10, `flags.minStateCoverage` 0.25): a state average
  is hidden (`state:null`, `stateNote` says why) if built from < 10 ZCTAs or < 25% of the state's
  ZCTAs with PLACES data. In the real DB this hides FOODINSECU for OR (3 ZCTAs), CO (5) and
  SD (15 of 362); every other state/measure passes (smallest: DC 29). Those ZIPs are compared
  with the US (`comparedTo:"us"`). In the fixture DB every state has 1 ZCTA, so fixture
  snapshots all compare with the US.
- **Age caveat** (`flags.ageCaveat`): on when **all 3 of BPHIGH, DIABETES, CHECKUP** are flagged
  `lower`. Blood pressure and diabetes fall with a younger population, but a healthy older area
  also has them lower; a lower checkup rate is what separates young adults. Real DB: 48104 on
  (−15.9, −6.5, −7.6 vs MI), 10025 off (BPHIGH and DIABETES lower, CHECKUP 80.5 vs 80.3
  similar), 42223 on (Fort Campbell), 19102 on (Center City), 59317 off. Adding OBESITY or LPA
  would have turned 10025 on.
- **42223 FOODINSECU:** missing in the 2025 release (fixture snapshot: `zip:null`), but the real
  DB fills it from the 2024 release (19.9, 2022 data), so the live 42223 has
  `dataYears.mixedReleases:true` and two PLACES entries in `sources[]`. The TN FOODINSECU average
  spans "2022–2023" for the same reason.
- **Facts JSON for Phase 4/5:** `measures[].{zip,state,us,comparedTo,difference,flag}`,
  `dataYears.{zipYears,zipReleases,mixedReleases,note}`, `place.note` for cross-state ZCTAs,
  `providers.note` ("registrations, not capacity"; `capped` → "N+"), `respiratory.illnesses.*.scope`
  plus a ready-made `respiratory.note`, `ageCaveat.{on,lowerMeasures,rule}`, `caveats[]`,
  `sources[]` (name, url, period). External sections are `{status:"unavailable", error}` on
  failure or when CDC has no rows (PR). Every number is either 1-decimal or a count, so the
  Phase 5 number validator can match against this JSON. The summarizer should ignore
  `fetchedAt`/`generatedAt` and the `rule`/`description` strings.
- **Timing (live, built server):** uncached 0.46–0.73 s (NPI dominates); cached 3–5 ms.
  `GET /api/health` reports `db`, the latest `ingest_run`, ZCTA totals (33,791 / 32,520 with
  PLACES) and cache entries.
- Snapshot tests live in `server/test/__snapshots__/snapshot.test.ts.snap`; re-run
  `npx vitest run -u` in `server/` after an intended change to the facts JSON.

---

## Phase 4 — Web UI with template summary (M–L)

**Goal:** a usable app end to end, before any AI is involved.

Tasks
- Routes: `/` (ZIP search) and `/zip/:zip` (the snapshot; also gives shareable URLs for free).
- Sections: header (ZIP, place, state, data year) · summary · measures table (ZIP / state / US
  values with neutral arrows) · access to care · flu/COVID/RSV "right now" (with "showing state" note on fallback) · sources & caveats.
- **Template summary:** a rule-based paragraph built from the flags. It becomes the AI
  fallback in Phase 5.
- Loading, `no_zcta`, not-found and partial-data states. Basic responsive layout.

Exit criteria
- All 5 test ZIPs render correctly; error states look intentional.
- Screenshot of 48104 and one rural ZIP saved to `.claude/screens/`.

**Phase 4 notes (2026-12-01)**
- **Template summary lives on the server:** `server/src/summary/template.ts` (`templateSummary(facts)` →
  `{ source: "template", paragraphs: [measures, right now], highlights: ≤3 }`). `SnapshotFacts` gained a
  `summary: SnapshotSummary` field (`source: "template" | "ai"`); `SummaryInput` = the facts without `summary`.
  It is set at the end of `buildSnapshot` (`server/src/snapshot/build.ts`, marked with a Phase 5 comment).
  **Phase 5 plugs in there** (or wraps it in `api.ts`): call the AI, validate, fall back to `templateSummary`.
- **Shared wording rules:** `server/src/summary/rules.ts` has `BANNED_PHRASES`, `findBannedPhrases`, `numbersIn`,
  `factNumbers` (every number in the facts JSON, values and strings, ignoring `generatedAt`/`fetchedAt`/`rule`/
  `description`/`url`/`summary`) and `unknownNumbers`. Reuse them in the Phase 5 validator. Numbers are normalized
  (`26` = `26.0`, signs dropped). Dates are written as "November 21, 2026" (the digits are still in `weekEnd`).
  `server/test/summary.test.ts` checks every fixture ZIP and branch for banned phrases, unknown numbers,
  ≤ 120 words and ≤ 3 highlights.
- **Template content:** a comparison sentence per basis ("Compared with the Michigan average" / "the US average"),
  `higherMeans`-aware wording ("Fewer adults had an annual checkup"; ACCESS2 reads "uninsurance"), "every health
  measure was similar" when nothing is flagged, the age caveat when `ageCaveat.on`, the survey years, and each
  illness's level + trend grouped by scope (county / "statewide in …"). Highlights: High/Very High respiratory
  activity first, then flagged measures by |difference|.
- **Types are shared, not copied:** `server/src/snapshot/types.ts` now has **no imports** (`Flag`, `AgeCaveat`,
  `Illness`, `Activity`, `IllnessActivity` moved there; `flags.ts` and `respiratory.ts` re-export them). The web
  imports it type-only via `web/src/types.ts`, and imports `server/src/summary/states.ts` (state names, also
  import-free) as a value. Keep both files import-free or the web typecheck will pull in Node code.
- **Web:** tiny history router (`web/src/router.ts`, no dependency), routes `/` and `/zip/:zip`; plain CSS
  (`web/src/styles.css`), neutral grays plus one blue for links/focus; arrows always come with text. The measures
  table becomes stacked cards below 640px. Data-year labels: the most common year goes in each column header, cells
  that differ get their own label, and every ZIP cell is labelled when `dataYears.note` is set (PA/KY, mixed
  years). Hidden state averages show "—" with a numbered footnote (`stateNote`, deduped). Client-side validation
  catches invalid ZIPs before any request. Formatting helpers are tested in `web/src/format.test.ts`; the root
  `npm test` runs both workspaces.
- **No live ZIP shows a US-basis comparison:** the only hidden state averages (FOODINSECU in OR/CO/SD) have no ZIP
  value either, so "vs US average" in the table appears only with the fixture DB. 57104 (SD) shows the footnote.
- **Screenshots:** `.claude/screens/zip-48104-desktop.png`, `zip-59317-desktop.png`, `zip-48104-mobile.png` (390px),
  `zip-48106-no-zcta.png`. Edge's `--headless --screenshot` can't render below a ~500px viewport, so these were
  taken through Edge's DevTools protocol (device-metrics override, full page) with a small Node script; nothing
  installed.
- `.claude/launch.json` runs `npm run dev` (port 5400) for the desktop app's preview tool.
- **API port is `API_PORT` (default 5401), not `PORT`** (fixed during review). The desktop
  preview runner sets `PORT=5400` for the web app; the API also read `PORT`, started on 5400,
  and every `/api` call got a 502. `vite.config.ts` already proxied to `API_PORT`. Preview
  config: `neighborhood-health` in the workspace-level `D:\Code\AI Workspace\.claude\launch.json`
  (the preview tool reads that file, not `neighborhood-health/.claude/launch.json`).
- Browser back/forward verified in the preview (search → snapshot → back → forward).

---

## Phase 5 — AI summary (M)

**Goal:** a plain-language summary that can't invent numbers or give advice.

Tasks
- `LlmProvider` interface with `FakeProvider` (deterministic, the default) and
  `AnthropicProvider` (Claude Haiku, `claude-haiku-5-5`), chosen by `LLM_MODE=fake|live`.
- Prompt: role, rules (use only the given facts, no advice, no causes, mention the age caveat
  when flagged, ≤ 120 words + up to 3 bullets), and the facts JSON. Structured output:
  `{ paragraphs: string[], highlights: string[] }`.
- Validator: every number in the output must appear in the facts; a banned-phrase list
  ("you should", "consult", "because", "risk of"…). Failure → retry once with the error
  → fall back to the template summary.
- Cache summaries by `zip + data version + prompt version`. Log each call (tokens, latency,
  pass/fail) to an `llm_call` table.
- Eval set: about 15 ZIPs (the 5 fixtures + 10 varied). `npm run eval` reports the pass rate
  and lists failures. In fake mode it tests the plumbing; in live mode, the prompt.

Exit criteria
- `npm run eval` passes in fake mode, offline.
- **With your go-ahead only:** one live eval run. Target: 0 invented numbers, 0 advice
  phrases, at least 90% of summaries mention the top flagged measure. Cost is a few cents.

**Phase 5 notes (2026-12-01)**
- **Code:** `server/src/summary/` — `prompt.ts` (`PROMPT_VERSION = "summary-v1"`, `SYSTEM_PROMPT`, canonical
  facts), `validate.ts` (validator on top of `rules.ts`), `llm.ts` (`LlmProvider`, `FakeProvider`, key guard),
  `anthropic.ts` (`AnthropicProvider`), `provider.ts` (`createProvider(env)`), `ai.ts` (`Summarizer`: cache,
  validate, retry, fallback, `llm_call` log). Eval: `server/src/eval/` + `server/test/fixtures/eval/`.
- **Live call shape:** `client.messages.parse({ model: "claude-haiku-5-5", max_tokens: 2000, system, messages,
  output_config: { format: zodOutputFormat({paragraphs: string[], highlights: string[]}), effort } })`; client
  `timeout: 20_000`, `maxRetries: 1`. No temperature/thinking/prefill. `stop_reason` other than `end_turn`
  (refusal, max_tokens) or `parsed_output === null` is a failed attempt. SDK errors are mapped by typed class.
  Env: `LLM_MODE` (fake default), `LLM_MODEL`, `LLM_EFFORT` (default `low`), `LLM_MAX_TOKENS`. Live mode refuses
  to start when `ANTHROPIC_API_KEY` is missing or starts with `sk-ant-fake`.
- **Flow:** attempt 1 → validator (unknown numbers, banned phrases, ≤ 120 words in paragraphs, 1–3 non-empty
  paragraphs, ≤ 3 highlights of ≤ 25 words) → on failure, attempt 2 with the previous answer + a user message
  listing the failures (a refusal is retried with the same request) → template with `fallbackReason`.
  A thrown error falls back at once (the SDK already retried) and is not cached.
- **Cache key:** `ai-summary:<zip>:` + sha256 of `[PROMPT_VERSION, model, effort, canonicalFacts]`, where
  canonical facts = the facts with keys sorted and `generatedAt`/`fetchedAt`/`rule`/`description`/`url`/
  `summary`/`sources` removed (`sources[].period` has the daily NPI fetch date). The same canonical JSON is the
  user message. TTL: 7 days for AI summaries, 1 day for fallbacks after invalid output/refusals.
- **Endpoint/UI:** `GET /api/snapshot/:zip` unchanged (template). `GET /api/snapshot/:zip/summary` →
  `{status:"ok", zip, summary, cached}` (400/404 as the snapshot). The page renders the template, shows
  "Writing the AI summary…", then swaps in the result; badge "AI summary" / "Automatic summary"; on any failure
  the template stays. `llm_call` rows: one per attempt + a `fallback` row (fake mode logs `mode='fake'`).
- **Eval:** `npm run eval` (offline, fake) → 14/14 summaries pass every check, 48106 skipped as `no_zcta`.
  ZIPs and reasons in `server/src/eval/zips.ts`: fixtures 10025 59317 48104 42223 48106, plus 19102 (PA older
  release, statewide respiratory), 00601 (PR, no measures), 57104 (SD hidden average), 32162 (The Villages) and
  85351 (Sun City) retirement, 78521 (Brownsville, 41.6% uninsured, High flu), 60623 (Chicago), 94110 (SF),
  57770 (Pine Ridge, rural), 38646 (Marks MS, rural, Very High flu). Facts captured once with
  `npm run eval:capture -w server` (real DB + public NPI/NSSP, 2026-12-02). CDC NSSP has no rows for AZ and CA,
  so 85351/94110 have respiratory `unavailable`. **(Wrong: a leading-zero FIPS bug, fixed in Phase 6; both re-captured.)** Top-measure check: the flagged measure with the largest
  |difference|; it counts as mentioned if the text contains its label or a term from `MEASURE_TERMS` in
  `server/src/eval/checks.ts`. Hard checks must be 100%; topMeasure/ageCaveat/statewide ≥ 90%.
- **Pending (needs the user's go-ahead): the live eval run**, `npm run eval -- --live` with a real key in `.env`.
  Estimated cost (chars/4 estimate, 14 billed ZIPs, ~2,170 input tokens each): ≈ $0.007 typical, ≤ $0.035 worst case
  (2 attempts each, every attempt at max_tokens 2000).

---

## Phase 6 — Hardening & MVP wrap-up (S)

Tasks
- Check the success criteria from overview §9 (timing, invalid ZIPs, spot-checks for 5 ZIPs).
- `README.md`: setup, `npm run ingest`, dev, eval, live-mode switch, data caveats.
- `npm run refresh`: re-ingest when CDC publishes a new PLACES release (pinned dataset ID in config).
- Delete dead code; confirm `.env` and `data/` stay out of git.

Exit criteria = **MVP done**: every item in overview §9 checked off.

**Phase 6 notes (2026-12-01)**

MVP checklist (overview §9):

| # | Criterion | Result | Evidence |
|---|---|---|---|
| 1 | Snapshot < 2 s cached, < 6 s uncached | ✅ | Built server (`server/dist`, `API_PORT=5411`). **Uncached**, NPI + respiratory cache rows deleted first, 18 ZCTAs in 17 states, sequential: **median 0.58 s, max 1.27 s, none over 6 s**. Slowest: 10065 Upper East Side 1.27 s (30 NPI requests, 2,243 providers), 43215 Columbus 1.09 s (31 requests, mental health capped), 02139 Cambridge 1.01 s; rural ZIPs 0.34–0.42 s (16 requests). **Cached**: 2–3 ms (first request after start 23 ms). `/summary` (fake) 3–5 ms; one 1.1 s outlier on 59317 with `latencyMs: 0`, not reproducible (most likely SQLite lock contention with the dev server sharing the DB). No fix needed. |
| 2 | Invalid / non-ZCTA ZIPs give a clear message | ✅ | Both endpoints: `12ab`, `1234`, `123456` → 400 `invalid` ("Enter a 5-digit US ZIP code, e.g. 48104."); `00000`, `48106`, `99999` → 404 `no_zcta` with the PO-box explanation. Web (headless Edge DOM): "Check the ZIP code … is not a 5-digit US ZIP code" / "No neighborhood data for this ZIP code". **Fresh clone** (tracked files copied to a temp dir, no `data/`, no `.env`): the server starts, `/api/health` → `db.ready:false` + "run `npm run ingest`", snapshot and summary routes → **503 `not_ingested`** (new; before Phase 6 every ZIP looked like `no_zcta`), web shows that message. Tests in `health.test.ts` and `web/src/api.test.ts`. |
| 3 | Every displayed number matches the source (5 ZIPs) | ✅ | 48104, 10025, 59317, 42223, 19102 vs fresh source queries: **PLACES** value + CI + year equal a fresh query of the release each value came from (48 values; 42223 FOODINSECU and all of 19102 from 2024 `4r2x-hcfq`, and the 2025 release confirmed empty for those); **state/US averages** equal `aggregate` (rounded) and an independent weighted-mean recompute from `measure_value` × `pop18plus` (99 checks); 19102 FOODINSECU state average correctly hidden with a note; **respiratory** level/trend/scope equal a fresh `rdmq-nq56` query (15); **providers** equal an independent NPI recount with the same 16 terms and rules (25 group counts, cap flags too; 97 requests). **Rendered page** (headless Edge `--dump-dom` against the dev server) shows the same values, CIs, averages, differences, provider totals, respiratory labels and population as the facts JSON (292 checks). 0 mismatches. |
| 4 | AI summaries pass the eval with zero invented numbers | ✅ fake mode; ⏳ live run pending the user's approval (`npm run eval -- --live`, est. ~$0.007) | `npm run eval`: 14/14 pass every hard check (unknownNumbers 14/14), topMeasure 12/12, ageCaveat 3/3, statewide 8/8, 0 retries, 0 fallbacks. |
| 5 | Runs fully offline in fake-LLM mode | ✅ | `server/test/setup/no-network.ts` (Vitest `setupFiles`) replaces `fetch` and blocks outbound TCP for the whole server suite; all tests pass with it, and a test proves a real fetch is rejected. Web tests stub `fetch`. `npm run eval` run with a Node `--import` preload that blocks `fetch`/TCP: 0 network attempts (the only socket was tsx's local IPC pipe), eval passed. |

Other changes and findings
- **Bug fixed: respiratory data missing for AL, AK, AZ, AR, CA, CO, CT.** `rdmq-nq56.fips` is a
  number column, so CDC returns `2000` (Alaska) / `2290` (Yukon-Koyukuk), not `02000`/`02290`;
  the row matching compared strings and found nothing. The Phase 5 note "CDC NSSP has no rows for
  AZ and CA" was this bug. `normalizeFips` pads back to 5 digits; cache key bumped to `resp:v2`;
  eval fixtures 85351 (AZ) and 94110 (CA) re-captured (both now statewide respiratory; eval still
  14/14). Found while checking 99701 (Fairbanks) in the timing run. PR (72) truly has no rows.
- **`npm run refresh`** (`server/src/ingest/refresh.ts`): (1) searches the Socrata catalog
  (`api.us.socrata.com/api/catalog/v1`, domain data.cdc.gov, "PLACES ZCTA") and reports PLACES
  ZCTA releases newer than the pinned one, whether CDC updated the pinned dataset after the last
  ingest, or whether it disappeared; it never switches; (2) re-downloads the pinned release(s)
  (`--refresh`) and re-ingests; (3) deletes expired cache rows. `--check` only reports. The
  ingest CLI logic moved to `ingest/pipeline.ts` (shared by `ingest` and `refresh`). Parsing in
  `ingest/releases.ts`, tested against a captured catalog response
  (`server/test/fixtures/catalog/places-zcta.json`). The regex accepts both "ZCTA Data, 2025
  release" and "ZCTA Data 2024 release" and skips the "GIS Friendly Format" tables. Current
  catalog: newest ZCTA release is 2025 (`qnzd-25i4`), so nothing newer.
- **Dead code:** `SnapshotError` (web, unused). `tsc --noUnusedLocals --noUnusedParameters` was
  already clean; every other export is used. No FluView/epiweek code remained; the fixtures README
  text was updated. `scripts/capture-fixtures.ts` is current (PLACES, NPI, NSSP) and kept; it
  gained `-- --out <dir>` and was verified by capturing into a temp dir.
- **Hygiene:** `git ls-files` has no `.env`, `data/`, `node_modules` or `dist/`; `.gitignore`
  covers all four. The API key is only passed to the SDK; no log line prints it (the startup log
  has mode/model/effort only).
- **Ingest download measured:** one 50k-row PLACES page = 13 MB in 12.5 s; 13 pages + crosswalk
  ≈ 160 MB, so a first ingest takes about 3–5 minutes.
- README rewritten for a fresh clone.

---

## After the MVP (unordered backlog)

| Phase | Idea | Notes |
|---|---|---|
| 7 | Compare two ZIPs side by side | Reuses the facts JSON; new prompt mode "compare" |
| 8 | Wastewater signal (CDC NWSS) | Second "right now" indicator, county/sewershed level |
| 9 | Census ACS context (median age, income) | Needs a free Census key; fixes the age-caveat heuristic |
| 10 | Map view | ZCTA shapes are large; consider simplified TopoJSON |
| 11 | Deploy | Static web + small server; the ingested DB ships as a file |

---

## Working rules for every phase

- Build with fake LLM mode; never enable live calls without asking.
- Every number on screen traces to a source and year.
- New API behaviors get a fixture before code depends on them.
- At the end of each phase: run the tests, update this doc's checkboxes, then commit.

## Progress

- [x] P0 Setup & fixtures
- [x] P1 PLACES ingest & aggregates
- [x] P2 NPI + CDC respiratory trends with cache
- [x] P3 Snapshot builder & API
- [x] P4 Web UI + template summary
- [x] P5 AI summary + evals (fake mode; live eval run pending the user's go-ahead)
- [x] P6 Hardening — MVP done (live eval run still pending the user's go-ahead)
