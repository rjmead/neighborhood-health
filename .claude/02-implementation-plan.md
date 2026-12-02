# Neighborhood Health Snapshot — Implementation Plan

Status: **Draft for review** · Created 2026-12-01
Scope: [`01-scope-overview.md`](01-scope-overview.md) (approved)

Each phase ends with something that runs and is tested. A phase starts only when the
previous phase's exit criteria pass. Sizes are rough (S ≈ an evening, M ≈ a weekend day,
L ≈ a weekend).

```
P0 Setup & fixtures ─► P1 PLACES ingest ─► P3 Snapshot API ─► P4 Web UI ─► P5 AI summary ─► P6 Hardening = MVP
                       P2 NPI + Flu    ──┘
```
P1 and P2 don't depend on each other and can be built in either order.

---

## Proposed layout

```
neighborhood-health/
├── .claude/                 planning docs (this folder)
├── config/
│   ├── measures.json        the 10 measures, labels, "higher means"
│   ├── taxonomy-groups.json NPI taxonomy codes → 6 provider groups
│   └── sources.json         dataset IDs, URLs, cache TTLs
├── data/                    SQLite DB + raw downloads (gitignored)
├── server/
│   ├── src/
│   │   ├── ingest/          PLACES + crosswalk loaders, aggregates
│   │   ├── sources/         npi.ts, fluview.ts, cache.ts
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

## Phase 2 — Live sources: NPI + FluView with cache (M)

**Goal:** normalized, cached access to the two on-demand sources.

Tasks
- `cache.ts`: SQLite table `cache(key, json, fetched_at, ttl)`, plus a polite fetch wrapper
  (timeout, 1 retry, User-Agent, at most N concurrent requests).
- `npi.ts`: query by `postal_code` (5-digit; NPI also matches ZIP+4 prefixes). Count
  providers by group using the **LOCATION** address only. Page at 200/request up to the
  API's cap, then report "N+". TTL 7 days.
- `config/taxonomy-groups.json`: map NPI taxonomy codes/descriptions → Primary care,
  Specialists, Mental health, Dental, Pharmacy, Hospital / facility. Unknown → "Other".
- `fluview.ts`: state ILI for the last 8 epiweeks (epiweek math via a small helper).
  Trend = compare the latest 2 weeks with the prior 2 (rising / flat / falling). TTL 1 day.
  Handle states missing from FluView (return "not available").

Tests
- Run against fixtures: grouping, paging cap, epiweek math, trend rule, cache hit/miss/expiry.

Exit criteria
- `npm run try:npi 48104` and `npm run try:flu MI` print sensible live output.
- All tests pass offline.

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
- Partial results: if NPI or FluView fails, return the rest with that section marked
  `unavailable`.

Tests
- Flag rule edge cases; each of the 5 fixture ZIPs → a stable snapshot (snapshot tests).

Exit criteria
- curl the endpoint for the 5 test ZIPs: correct JSON, < 2 s cached.

---

## Phase 4 — Web UI with template summary (M–L)

**Goal:** a usable app end to end, before any AI is involved.

Tasks
- Routes: `/` (ZIP search) and `/zip/:zip` (the snapshot; also gives shareable URLs for free).
- Sections: header (ZIP, place, state, data year) · summary · measures table (ZIP / state / US
  values with neutral arrows) · access to care · flu "right now" · sources & caveats.
- **Template summary:** a rule-based paragraph built from the flags. It becomes the AI
  fallback in Phase 5.
- Loading, `no_zcta`, not-found and partial-data states. Basic responsive layout.

Exit criteria
- All 5 test ZIPs render correctly; error states look intentional.
- Screenshot of 48104 and one rural ZIP saved to `.claude/screens/`.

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

---

## Phase 6 — Hardening & MVP wrap-up (S)

Tasks
- Check the success criteria from overview §9 (timing, invalid ZIPs, spot-checks for 5 ZIPs).
- `README.md`: setup, `npm run ingest`, dev, eval, live-mode switch, data caveats.
- `npm run refresh`: re-ingest when CDC publishes a new PLACES release (pinned dataset ID in config).
- Delete dead code; confirm `.env` and `data/` stay out of git.

Exit criteria = **MVP done**: every item in overview §9 checked off.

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
- [ ] P2 NPI + FluView with cache
- [ ] P3 Snapshot builder & API
- [ ] P4 Web UI + template summary
- [ ] P5 AI summary + evals
- [ ] P6 Hardening — MVP done
