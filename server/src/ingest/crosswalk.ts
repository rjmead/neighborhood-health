import { uspsForFips } from './states.js';

/** One ZCTA's state assignment, derived from the Census ZCTA-to-county relationship file. */
export interface ZctaAssignment {
  zcta: string;
  stateFips: string;
  state: string;
  /** Share of the ZCTA's land area that lies in the assigned state (1 when the ZCTA has no land). */
  landShare: number;
  /** True when the ZCTA has land or water in more than one state. */
  multiState: boolean;
  /** Main county: the county in the assigned state with the most of the ZCTA's land. */
  countyFips: string;
  countyName: string;
}

interface Part {
  land: number;
  water: number;
}

interface StatePart extends Part {
  /** county GEOID -> land/water of the ZCTA inside that county */
  counties: Map<string, Part & { name: string }>;
}

/** True when `a` beats `b`: more land, then more water, then the lower id. */
function better(a: Part, aId: string, b: Part | undefined, bId: string): boolean {
  if (!b) return true;
  if (a.land !== b.land) return a.land > b.land;
  if (a.water !== b.water) return a.water > b.water;
  return aId < bId;
}

const REQUIRED = ['GEOID_ZCTA5_20', 'GEOID_COUNTY_20', 'NAMELSAD_COUNTY_20', 'AREALAND_PART', 'AREAWATER_PART'] as const;

/**
 * Parses `tab20_zcta520_county20_natl.txt` (pipe-delimited, UTF-8 BOM) and assigns every ZCTA
 * to exactly one state: the state with the largest land area; ties go to the larger water area,
 * then to the lowest state FIPS. Within that state the main county is picked the same way.
 * Rows with an empty ZCTA (county land outside any ZCTA) are skipped.
 */
export function parseCrosswalk(text: string): Map<string, ZctaAssignment> {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  const header = (lines[0] ?? '').split('|').map((h) => h.trim());
  const idx = Object.fromEntries(
    REQUIRED.map((name) => {
      const i = header.indexOf(name);
      if (i < 0) throw new Error(`Crosswalk header is missing column ${name}`);
      return [name, i];
    }),
  ) as Record<(typeof REQUIRED)[number], number>;

  // zcta -> state fips -> summed land/water
  const parts = new Map<string, Map<string, StatePart>>();
  for (let n = 1; n < lines.length; n++) {
    const line = lines[n];
    if (!line) continue;
    const cols = line.split('|');
    const zcta = cols[idx.GEOID_ZCTA5_20]?.trim();
    const county = cols[idx.GEOID_COUNTY_20]?.trim();
    if (!zcta || !county) continue;
    const fips = county.slice(0, 2);
    const land = Number(cols[idx.AREALAND_PART]) || 0;
    const water = Number(cols[idx.AREAWATER_PART]) || 0;
    let byState = parts.get(zcta);
    if (!byState) parts.set(zcta, (byState = new Map()));
    const p = byState.get(fips) ?? { land: 0, water: 0, counties: new Map() };
    p.land += land;
    p.water += water;
    const c = p.counties.get(county) ?? { land: 0, water: 0, name: cols[idx.NAMELSAD_COUNTY_20]?.trim() ?? '' };
    c.land += land;
    c.water += water;
    p.counties.set(county, c);
    byState.set(fips, p);
  }

  const out = new Map<string, ZctaAssignment>();
  for (const [zcta, byState] of parts) {
    let bestFips = '';
    let best: StatePart | undefined;
    let totalLand = 0;
    for (const [fips, p] of byState) {
      totalLand += p.land;
      if (better(p, fips, best, bestFips)) {
        best = p;
        bestFips = fips;
      }
    }
    const state = uspsForFips(bestFips);
    if (!best || !state) throw new Error(`ZCTA ${zcta}: unknown state FIPS ${bestFips}`);
    let countyFips = '';
    let county: (Part & { name: string }) | undefined;
    for (const [geoid, c] of best.counties) {
      if (better(c, geoid, county, countyFips)) {
        county = c;
        countyFips = geoid;
      }
    }
    out.set(zcta, {
      zcta,
      stateFips: bestFips,
      state,
      landShare: totalLand > 0 ? best.land / totalLand : 1,
      multiState: byState.size > 1,
      countyFips,
      countyName: county?.name ?? '',
    });
  }
  return out;
}
