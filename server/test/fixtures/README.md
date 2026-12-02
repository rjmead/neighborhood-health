# Test fixtures

Real API responses captured by `npm run capture-fixtures` (`scripts/capture-fixtures.ts`)
on 2026-12-01. Tests use these so they run offline (the server's Vitest setup blocks real network
access). Re-running the script overwrites them with fresh data (`-- --out <dir>` writes elsewhere); `manifest.json` records what was fetched and the
verification result for each ZIP.

## The 5 test ZIPs

| ZIP | Category | Place | How the category was verified |
|---|---|---|---|
| `10025` | Urban | Upper West Side, Manhattan, NY | 1 crosswalk row (New York County, NY). PLACES: all 10 measures, population 95,424 (script check: ≥ 50k). NPI first page is full (200). |
| `59317` | Rural | Broadus, Powder River County, MT | 1 crosswalk row (Powder River County, MT, ~3,640 km² land). PLACES: all 10 measures, population 1,045 (script check: < 5k). NPI: only 26 results. |
| `48104` | College town | Ann Arbor, MI (University of Michigan) | 1 crosswalk row (Washtenaw County, MI). PLACES: all 10 measures, population 41,588. |
| `42223` | Cross-state ZCTA | Fort Campbell, KY/TN (Army post on the state line) | Crosswalk has counties in **2 states**: Christian County KY (25.2 km² land) and Montgomery County TN (31.0 km² land). USPS calls it a KY ZIP, but the larger land overlap is in **TN**, so the Phase 1 "largest land area" rule will assign TN. PLACES: only **9 of 10** measures (`FOODINSECU` is missing). |
| `48106` | No ZCTA | Ann Arbor, MI (PO-box-only ZIP) | **0** crosswalk rows and **0** PLACES rows. NPI still returns a full page (200) because providers register PO-box/LOCATION addresses in it; only 54 of those 200 have a LOCATION address in 48106. State (MI) is hard-coded in the script since the crosswalk can't supply it. |

## Files

| Path | Content |
|---|---|
| `crosswalk-head.txt` | First 200 lines of `tab20_zcta520_county20_natl.txt` (pipe-delimited, starts with a UTF-8 BOM; the first data rows have an **empty ZCTA**: county land not in any ZCTA). |
| `crosswalk-zips.txt` | Header + every crosswalk row for the 5 ZIPs (4 rows; 48106 has none). |
| `places/<zip>.json` | Socrata rows for the 10 configured measures, `$where=locationname='<zip>' AND measureid in(...)`, ordered by `measureid`. Raw, untrimmed. |
| `npi/<zip>.json` | NPI Registry `postal_code=<zip>&limit=200`, first page only. **Trimmed**: each result keeps `number`, `enumeration_type`, selected `basic` fields, `addresses` (purpose, city, state, postal_code, country), `practiceLocations`, `taxonomies` (code, desc, primary, state). Dropped: identifiers, other names, endpoints, street lines, phone/fax. Untrimmed pages are ~250 KB each. |
| `respiratory/<countyFips>.json` | CDC NSSP ED visit trajectories (`rdmq-nq56`): the latest 12 rows for the county, its state (`<ss>000`) and the US (`0`). Counties: each test ZIP's main county (26161, 30075, 36061, 47125) plus **42101 Philadelphia**. 36061 and 42101 are "Data Unavailable" at county level (state fallback cases). |
| `catalog/places-zcta.json` | Socrata catalog search for "PLACES ZCTA" on data.cdc.gov (captured by hand 2026-12-02, trimmed to id/name/dates). Used by the `npm run refresh` release-detection tests. |
| `eval/<zip>.json` | Facts JSON for the 15 eval ZIPs (`npm run eval:capture -w server`). |
| `manifest.json` | Fetch time, per-ZIP verification, counts, missing measures, main county, respiratory weeks. |

## Quirks worth knowing (for Phases 1–2)

- **PLACES** values are all strings (`"data_value": "5.4"`); numbers need parsing. Rows carry
  `totalpopulation` and `totalpop18plus` (also strings) and a `geolocation` point, but **no state**:
  the state must come from the crosswalk. Some ZCTAs lack some measures (42223 has no `FOODINSECU`).
- **Crosswalk** land areas are in m² (`AREALAND_PART`); state = first 2 digits of `GEOID_COUNTY_20`.
- **NPI** `postal_code` search matches more than LOCATION addresses: for 10025 only 130 of 200
  results have a LOCATION address in the ZIP (others match via mailing address). LOCATION postal
  codes may be 5 or 9 digits. Phase 2 must filter on LOCATION.
- **NPI paging cap**: `skip` above 1000 is silently treated as 1000, so one search returns at
  most 1,200 results. Phase 2 therefore searches per `taxonomy_description` (see
  `config/taxonomy-groups.json`). The `npi/<zip>.json` fixtures are plain `postal_code` pages;
  they're used to test classification and the LOCATION filter, not the search step.
- **NSSP respiratory**: levels/trends are labels ("Low", "Increasing", "Data Unavailable",
  "Limited Data", "Sparse"); `fips` is text; state rows have `fips` = state FIPS + `000`.
- **FluView (historical, no longer used)**: the legacy `api.delphi.cmu.edu/epidata/fluview/` endpoint is **retired for data after
  2026-09-22** (headers `deprecation`/`sunset`, successor linked from the response). A request whose
  epiweeks are *all* after the cutoff (e.g. the last 8 weeks, `202639-202648`) returns
  `result: -3`. A range that starts on or before epiweek `202638` still returns current data
  (through issue 202646). The script falls back to that and notes it in `_fixture.note`. NY data
  lags (latest issue 202645) and starts at 202640. Rate-limit headers show 60 requests per window.
  Replaced by CDC NSSP; see `.claude/03-respiratory-data-decision.md`.
