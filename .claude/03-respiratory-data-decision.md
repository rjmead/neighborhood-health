# Decision: replacing Delphi FluView for the "right now" section

Status: **Decided 2026-12-01: Option A** (CDC NSSP trajectories, county with state fallback) · Researched 2026-12-01 (all endpoints tested live, no key)

## Why this is needed

The plan's Phase 2 used Delphi's V3 FluView endpoint (`api.delphi.cmu.edu/epidata/fluview/`).
It now refuses data after 2026-09-22 (deprecation and sunset headers). Delphi's docs list it as
"Migrated to V5 (2026-10-31)". A loophole (starting the query at or before epiweek 202638)
still returns current weeks, but we shouldn't build on it.

## Options tested

| # | Source | Geography | What it gives | Access | Fresh to |
|---|---|---|---|---|---|
| **A** | **CDC NSSP ED Visit Trajectories** `data.cdc.gov` `rdmq-nq56` (Socrata, same client as PLACES) | **County** (via Health Service Area), plus a **state** row and a **US** row | For **flu, COVID and RSV**: CDC's own **level** (Very Low → Very High) and **trend** (Increasing / Decreasing / …) | No key | Week ending 2026-11-21 (updated 2026-11-25) |
| B | Delphi V5 `fluview_ilinet` `delphi.cmu.edu/epidata/v5/snapshot/` | State | Numeric % flu-like illness per week (the same data as before) | No key; **60 req/hour, 3/min on snapshot** without a free key | Week ending 2026-11-21 |
| C | Delphi V5 `nssp` | County, state, metro, … | Numeric % of emergency visits for flu, COVID, RSV | Same limits as B | Week ending 2026-11-21 |
| D | CDC "Level of ARI Activity by State" `f3zz-zga5` | State | One combined respiratory-illness level + % of visits | No key | Week ending 2026-11-21 |

What the samples showed
- **A, Washtenaw County (48104):** flu "Increasing, Low"; COVID "Increasing, Low"; RSV "Increasing, Low".
  Powder River, MT (59317): flu "Sparse, Very Low"; COVID/RSV "Limited Data".
- **A has gaps at county level:** in the latest week about 25% of counties are "Data Unavailable",
  **including New York County (10025) and Philadelphia (19102)**. Every state row and the US row
  have values, so falling back to the state level always works.
- **B** returns CSV; reference-week filter is `reference_times=>=YYYY-MM-DD`. NY values are a
  derived blend (`fill_method=nyc_plus_ny_minus_nyc`). State only.
- **D** is a single blended level (e.g. MI "Low", 11.7% of visits), with no flu/COVID/RSV split.

## Recommendation: **Option A** (CDC NSSP trajectories), with state fallback

Why
1. **More local than before:** county-level where available instead of state-only, and it always
   has a state row to fall back on.
2. **Three illnesses, not one:** flu, COVID and RSV from the same row.
3. **CDC already did the interpretation:** the levels and trend words come from CDC. Our code
   doesn't have to invent "high" thresholds, and the AI summary only repeats CDC's labels.
   This fits the "code computes, AI explains" rule even better than raw percentages.
4. **Same plumbing as PLACES:** Socrata, no key, no tight rate limit, and an official CDC source
   (Delphi is an academic mirror that just changed its API).

Trade-offs
- **No numbers**, only categories. That's fine for a snapshot page. If we later want a small
  trend chart, CDC's companion dataset `vutn-jzwm` has the weekly % of visits by state.
- **County gaps** (about 25%, including big cities): the UI must say "county data unavailable,
  showing state" when it falls back.
- **The county is assigned per ZIP:** we need each ZCTA's main county (largest land area). The
  crosswalk already has it, but Phase 1 only stored the state. This is a small Phase 1 addition
  (a `county_fips` column).

## What changes in the plan if A is chosen

- **Phase 1 addition:** store `county_fips` (largest land share) on `zcta`, plus a test.
- **Phase 2:** replace the `fluview.ts` task with `respiratory.ts`. It fetches the latest week
  from `rdmq-nq56` for the ZIP's county, plus the state row (and the US row for context).
  If the county shows "Data Unavailable" or "Limited Data", use the state row and label it.
  Cache TTL 1 day; the data updates weekly.
- **Overview §3:** "Right now" becomes **flu, COVID and RSV activity** (level + trend), not just
  state flu-like-illness level.
- **Fixtures:** re-capture for the 5 test ZIPs; drop the FluView fixtures.

Alternatives if you'd rather keep a number: use **B** (same flu % as before; the free Delphi
key removes the rate limits) or show **D**'s single state level.
