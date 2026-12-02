# Neighborhood Health Snapshot — MVP Scope Overview

Status: **MVP complete** (Phases 0–6; live AI eval pending) · Created 2026-12-01 · Decisions recorded 2026-12-01 (§12)
Next doc: [`02-implementation-plan.md`](02-implementation-plan.md)

---

## 1. One-liner

Enter a US ZIP code. Get a one-page health profile of that area: key health measures
compared with the state and the nation, how many healthcare providers are nearby, and
current flu, COVID and RSV activity. An AI-written summary explains it in plain language.

## 2. Who it's for

- **Primary:** me, as a portfolio piece / learning project for AI workflows with public data.
- **Secondary:** a curious resident, someone comparing places to move, a student or journalist
  who wants a quick read on an area.
- **Not for:** clinical decisions, individual medical advice, insurance or policy use.

## 3. MVP user flow

1. User types a ZIP code (e.g. `48104`).
2. App resolves it to a ZCTA (ZIP Code Tabulation Area) and its state.
3. App shows the **snapshot page**:
   - **Health measures** (about 10 chosen from CDC PLACES' 40): ZIP value, state average,
     US average, with a simple "higher / similar / lower" indicator.
   - **Access to care:** count of providers in the ZIP by broad type (primary care,
     mental health, dental, pharmacies & pharmacists, hospitals). Specialists are not counted
     (see Phase 2 notes in the plan).
   - **Right now:** flu, COVID and RSV activity for the ZIP's county (CDC's level and trend),
     falling back to the state when county data is unavailable.
   - **AI summary:** 1–2 short paragraphs saying what stands out and what doesn't,
     plus a fixed note that this is not medical advice.
   - **Sources & caveats:** data year, the "modeled estimate" caveat, links to each source.
4. Optional: compare two ZIPs side by side (stretch goal, see §5).

## 4. Data sources (checked live 2026-12-01)

| Source | Use | Access | Checked |
|---|---|---|---|
| **CDC PLACES — ZCTA, 2025 release** (`data.cdc.gov` dataset `qnzd-25i4`, Socrata API) | 40 health measures per ZCTA (chronic disease, risk behaviors, prevention, uninsured rate), plus population | No key (an optional app token raises rate limits) | ✅ Works; 40 measures returned for 48104. Has **no data for PA and KY** on our measures, so those are filled from the 2024 release (`4r2x-hcfq`, 2022 data; 2021 for blood pressure). |
| **NPI Registry API** (`npiregistry.cms.hhs.gov/api/?version=2.1`) | Providers by `postal_code` + taxonomy | No key | ✅ Works |
| **CDC NSSP ED Visit Trajectories** (`data.cdc.gov` dataset `rdmq-nq56`, Socrata API) | Weekly flu, COVID and RSV activity **level** and **trend**, by county (via Health Service Area), state and US | No key | ✅ Works (week ending 2026-11-21). About 25% of counties are "Data Unavailable" (incl. NYC, Philadelphia); state rows always have values (no rows for Puerto Rico). `fips` is numeric (Alaska = `2000`). Chosen in [`03-respiratory-data-decision.md`](03-respiratory-data-decision.md) |
| ~~Delphi Epidata — FluView~~ | Weekly state flu-like-illness rate | No key | ❌ **Retired** for data after 2026-09-22. Replaced by the CDC NSSP row above |
| **ZCTA → county crosswalk** (Census 2020 relationship file `tab20_zcta520_county20_natl.txt`; state = first 2 digits of the county FIPS) | Map ZIP to state; build state averages | Static file, no API | ✅ Downloads |
| ~~Census ACS API~~ | Income and insurance context | **Now requires a free key** | ❌ Redirects to `missing_key.html`. **Deferred** (PLACES already has uninsured rate) |

### Important data caveats (these shape the design)
- **ZIP ≠ ZCTA.** Some ZIPs (PO boxes, single buildings) have no ZCTA. The app must say so
  rather than fail silently.
- **PLACES values are modeled estimates** with confidence intervals, not counts. The UI and
  AI summary must not overstate small differences. Rule: only call a difference "notable" if
  the confidence intervals don't overlap, or the gap is ≥ X percentage points.
- **ZCTA rows are crude prevalence only (no age-adjusted values).** Areas with very young or
  old populations will differ for age reasons alone (e.g. a college town looks "healthier").
  The UI and the AI summary must mention this when it applies; showing median age is a later
  idea (it needs the Census key).
- **PLACES data lags** (2025 release ≈ 2023 survey data). Show the data year.
- **Volume:** about 1.17M rows (≈ 32k ZCTAs × 40 measures). Ingest in pages, once.
- **NPI counts are registrations, not capacity.** Mailing vs. practice address matters (use
  the practice LOCATION address). Some providers register a ZIP they don't practice in.
- **Respiratory data is county-level only where CDC has it.** When it falls back to the state,
  the UI must say so. CDC's levels and trends are labels, not numbers; we show them as-is.

## 5. Scope

### In scope (MVP)
- ZIP lookup → snapshot page (§3).
- About 10 curated PLACES measures, with state and US comparisons. State and US averages
  are computed by us, population-weighted across ZCTAs.
- Provider counts in 5 broad groups (from each provider's primary NPI taxonomy code).
- Flu, COVID and RSV level + trend for the ZIP's main county, with state fallback (CDC NSSP).
- AI summary: the model gets **computed facts only** and explains them. It does no math
  and invents no numbers.
- Local cache (SQLite) so repeat lookups are fast and the public APIs aren't hammered.
- Fake-LLM mode by default; live model calls only behind an explicit flag.

### Stretch (only if MVP lands cleanly)
- Side-by-side comparison of two ZIPs.
- Shareable URL per ZIP (`/zip/48104`).
- Wastewater surveillance (CDC NWSS) as a second "right now" signal.

### Out of scope (MVP)
- User accounts, saved profiles, any personal health data.
- Maps / choropleths (nice later, but a big UI cost).
- Census ACS context (requires a key; revisit later).
- Air quality (AirNow and AQS require keys).
- Medical advice, risk scores for individuals, "you should…" recommendations.
- Deployment / hosting (local-only for the MVP).

## 6. High-level architecture

```
                ┌──────────── one-time / periodic ingest ────────────┐
CDC PLACES ───► │ pull all ZCTA rows → SQLite                        │
ZCTA crosswalk ►│ map ZCTA→state → precompute state & US averages    │
                └────────────────────────────────────────────────────┘
                                     │
User ZIP ──► API server ──► snapshot builder ──► facts JSON ──► AI summarizer ──► UI
                               │      ▲                          (Claude Haiku;
                     on-demand │      │ cache (SQLite, TTL)       fake by default)
                               ▼      │
                    NPI Registry  +  CDC NSSP trends
```

Key design rules:
1. **Code computes, AI explains.** All comparisons and flags are decided by code; the model
   receives a small facts JSON and writes prose only.
2. **Bulk data is ingested, live data is cached.** PLACES (updated yearly) is loaded once.
   NPI and NSSP trends are fetched on demand and cached (about 7 days for NPI, 1 day for NSSP).
3. **Every number on screen traces to a source + year.**

## 7. Proposed stack

Same as the Job-Search project, so the patterns carry over:
- **Backend:** Node + TypeScript, small HTTP API (Express or Fastify), `better-sqlite3`.
- **Frontend:** React + Vite.
- **AI:** Claude Haiku via the Anthropic SDK; structured input → short prose output.
  A fake/stub provider is the default.
- **Tests:** Vitest; fixture JSON captured from each API so tests run offline.

## 8. AI workflow details

- **Input:** facts JSON, e.g. `{zip, state, dataYear, measures:[{name, zip, state, us,
  ciLow, ciHigh, flag:"higher"|"similar"|"lower"}], providers:{...}, respiratory:{scope:"county"|"state", flu:{level, trend}, covid:{...}, rsv:{...}}}`.
- **Output:** 2 short paragraphs + up to 3 "stand-out" bullets. The disclaimer is fixed in the
  UI, not generated.
- **Guardrails:** the prompt forbids new numbers, advice and causal claims ("because…");
  a validation step checks that every number in the output appears in the facts JSON.
  On failure → retry once → fall back to a template summary.
- **Evals (small):** about 15 fixture ZIPs (urban/rural/college town/no-ZCTA) with checks:
  no invented numbers, no advice language, mentions the top flagged measures.
- **Cost:** about 1 Haiku call per *uncached* ZIP; summaries cached per ZIP + data version.

## 9. MVP success criteria

- [x] Any valid ZCTA returns a snapshot in < 2 s when cached, < 6 s when not (measured: cached
  2–25 ms; uncached median 0.6 s, max 1.3 s over 18 ZCTAs).
- [x] Non-ZCTA / invalid ZIPs give a clear message, not an error (also a fresh clone before the
  first ingest: 503 "run `npm run ingest`").
- [x] Every displayed number matches the source data (spot-checked for 5 ZIPs, 0 mismatches).
- [x] AI summaries pass the eval set with zero invented numbers (fake mode; the live run awaits
  the go-ahead).
- [x] Runs fully offline in fake-LLM mode (for development and tests).

Evidence: Phase 6 notes in [`02-implementation-plan.md`](02-implementation-plan.md).

## 10. Risks

| Risk | Mitigation |
|---|---|
| Federal datasets moved or removed (this happened in 2025) | Ingest PLACES to SQLite and keep the raw download; pin the dataset ID in config |
| NPI API paging limits (max 200/page; `skip` above 1000 is silently ignored, so ~1,200 per query) | Search per taxonomy term; show "N+" when a search hits the cap |
| Taxonomy → "primary care" mapping is fuzzy | Small hand-made mapping table; document it in the UI |
| AI overstates small differences | Code decides the flags; the model only sees the flags |
| Socrata rate limits | Bulk ingest once; register a free app token later if needed |

## 11. Open questions

None blocking. See §12 for the decisions.

## 12. Decisions (2026-12-01)

| Question | Decision |
|---|---|
| Stack | Node + TypeScript + React (Vite) + SQLite, matching Job-Search |
| Measures | Claude proposes; the starting set is below and lives in a config file, so it's easy to change |
| Two-ZIP comparison | **Later phase**, not in the MVP |
| AI | Claude Haiku; fake provider by default, live calls only when explicitly enabled |
| Code location | `neighborhood-health/` (this folder's parent) |

### Starting measure set (10, all crude prevalence among adults)

| Group | PLACES `measureid` | Shown as | Higher means |
|---|---|---|---|
| Chronic disease | `DIABETES` | Diabetes | worse |
| Chronic disease | `OBESITY` | Obesity | worse |
| Chronic disease | `BPHIGH` | High blood pressure | worse |
| Mental health | `DEPRESSION` | Depression | worse |
| Mental health | `MHLTH` | Frequent mental distress | worse |
| Risk behavior | `CSMOKING` | Current smoking | worse |
| Risk behavior | `LPA` | Physical inactivity | worse |
| Access | `ACCESS2` | No health insurance (ages 18–64) | worse |
| Access | `CHECKUP` | Annual checkup | better |
| Social needs | `FOODINSECU` | Food insecurity | worse |

The "higher means" column only decides wording ("fewer adults had a checkup"). The UI uses
neutral higher/lower arrows, not red/green value judgments.
