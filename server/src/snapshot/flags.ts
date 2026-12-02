import type { FlagConfig } from '../config.js';

export type Flag = 'higher' | 'similar' | 'lower';

/** Rounds to 1 decimal, the precision PLACES publishes. Every number in the facts JSON uses it. */
export function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** Floating-point slack so a gap of exactly the threshold (e.g. 30.7 - 28.7) counts. */
const EPS = 1e-9;

export interface FlagInput {
  value: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  /** The comparison average (already rounded to 1 decimal). */
  average: number | null;
}

/**
 * higher / lower only if the ZIP's confidence interval excludes the average AND the gap is at
 * least the threshold; otherwise similar. No value or no average → null (no flag).
 * A missing CI bound is treated as "no CI information", so only the gap decides.
 */
export function flagMeasure(input: FlagInput, thresholdPp: number): Flag | null {
  const { value, ciLow, ciHigh, average } = input;
  if (value === null || average === null) return null;
  const gap = round1(value - average);
  if (Math.abs(gap) + EPS < thresholdPp) return 'similar';
  if (ciLow !== null && ciHigh !== null && ciLow - EPS <= average && average <= ciHigh + EPS) return 'similar';
  return gap > 0 ? 'higher' : 'lower';
}

/**
 * Small-state rule: a state average is usable only if it is built from at least
 * `minStateZctas` ZCTAs and at least `minStateCoverage` of the state's ZCTAs that have PLACES data.
 * Returns null when usable, otherwise the reason it is hidden.
 */
export function stateAverageHiddenReason(
  zctaCount: number,
  stateZctasWithData: number,
  cfg: Pick<FlagConfig, 'minStateZctas' | 'minStateCoverage'>,
): string | null {
  if (zctaCount < cfg.minStateZctas) {
    return `State average hidden: built from only ${zctaCount} ZCTA${zctaCount === 1 ? '' : 's'} (minimum ${cfg.minStateZctas}).`;
  }
  if (stateZctasWithData > 0 && zctaCount / stateZctasWithData < cfg.minStateCoverage) {
    return `State average hidden: only ${zctaCount} of the state's ${stateZctasWithData} ZCTAs have this measure.`;
  }
  return null;
}

export interface AgeCaveat {
  on: boolean;
  /** Age-linked measures flagged lower than their comparison average. */
  lowerMeasures: string[];
  /** The configured age-linked measure set. */
  checkedMeasures: string[];
  rule: string;
}

/** MVP age heuristic: on when at least `minLower` of the age-linked measures are flagged lower. */
export function ageCaveat(flags: ReadonlyMap<string, Flag | null>, cfg: FlagConfig['ageCaveat']): AgeCaveat {
  const lowerMeasures = cfg.measureIds.filter((id) => flags.get(id) === 'lower');
  return {
    on: lowerMeasures.length >= cfg.minLower,
    lowerMeasures,
    checkedMeasures: [...cfg.measureIds],
    rule:
      `On when at least ${cfg.minLower} of ${cfg.measureIds.join(', ')} are lower than the comparison average. ` +
      'These rates rise with age, so a young population (e.g. a college town or military post) looks healthier for age reasons alone; PLACES ZCTA values are not age-adjusted.',
  };
}
