import type { MeasureFacts, SnapshotSummary, SummaryInput } from '../snapshot/types.js';
import { findBannedPhrases, unknownNumbers, wordCount } from '../summary/rules.js';
import { MAX_HIGHLIGHTS, MAX_WORDS } from '../summary/validate.js';

/**
 * Eval checks for one summary. The first four are the validator's hard rules; the last three
 * check that the summary says what matters for this ZIP.
 */
export const CHECK_NAMES = ['unknownNumbers', 'bannedPhrases', 'words', 'highlights', 'topMeasure', 'ageCaveat', 'statewide'] as const;
export type CheckName = (typeof CHECK_NAMES)[number];

export interface CheckResult {
  name: CheckName;
  /** null = not applicable to this ZIP. */
  pass: boolean | null;
  detail: string;
}

/**
 * Terms that count as naming a measure. Matching is case-insensitive substring on the summary
 * text (paragraphs + highlights); the measure's own label (lower-cased) always counts too.
 */
export const MEASURE_TERMS: Record<string, string[]> = {
  DIABETES: ['diabetes'],
  OBESITY: ['obesity', 'obese'],
  BPHIGH: ['blood pressure', 'hypertension'],
  DEPRESSION: ['depression'],
  MHLTH: ['mental distress', 'mental health'],
  CSMOKING: ['smok'],
  LPA: ['physical inactivity', 'physically inactive', 'inactivity', 'physical activity'],
  ACCESS2: ['uninsur', 'health insurance', 'insurance'],
  CHECKUP: ['checkup', 'check-up', 'check up'],
  FOODINSECU: ['food insecur'],
};

/** The flagged (higher/lower) measure with the largest |difference|, or null if none is flagged. */
export function topFlaggedMeasure(facts: SummaryInput): MeasureFacts | null {
  const flagged = facts.measures
    .filter((m) => (m.flag === 'higher' || m.flag === 'lower') && m.difference !== null)
    .sort((a, b) => Math.abs(b.difference!) - Math.abs(a.difference!) || a.id.localeCompare(b.id));
  return flagged[0] ?? null;
}

export function mentionsMeasure(text: string, m: Pick<MeasureFacts, 'id' | 'label'>): boolean {
  const lower = text.toLowerCase();
  return [m.label.toLowerCase(), ...(MEASURE_TERMS[m.id] ?? [])].some((t) => lower.includes(t));
}

// "age" as a word (not "ages 18–64" from the uninsured label), "young"/"younger", or "age-adjusted".
const AGE_RE = /\b(young|younger|age-adjusted|age)\b/i;
const STATEWIDE_RE = /\b(statewide|state-wide|state-level|state level|whole state|entire state|across the state)\b/i;

export function runChecks(summary: Pick<SnapshotSummary, 'paragraphs' | 'highlights'>, facts: SummaryInput): CheckResult[] {
  const text = [...summary.paragraphs, ...summary.highlights].join('\n');
  const unknown = unknownNumbers(summary, facts);
  const banned = findBannedPhrases(text);
  const words = wordCount(summary.paragraphs.join(' '));
  const top = topFlaggedMeasure(facts);
  const r = facts.respiratory;
  const stateScoped = r.status === 'ok' ? (['flu', 'covid', 'rsv'] as const).filter((i) => r.illnesses[i].scope === 'state') : [];
  return [
    { name: 'unknownNumbers', pass: unknown.length === 0, detail: unknown.join(', ') },
    { name: 'bannedPhrases', pass: banned.length === 0, detail: banned.join(', ') },
    { name: 'words', pass: words <= MAX_WORDS, detail: `${words} words` },
    { name: 'highlights', pass: summary.highlights.length <= MAX_HIGHLIGHTS, detail: `${summary.highlights.length} highlights` },
    top
      ? { name: 'topMeasure', pass: mentionsMeasure(text, top), detail: `${top.id} (${top.label}, ${top.difference})` }
      : { name: 'topMeasure', pass: null, detail: 'no flagged measure' },
    facts.ageCaveat.on
      ? { name: 'ageCaveat', pass: AGE_RE.test(text), detail: 'age caveat on' }
      : { name: 'ageCaveat', pass: null, detail: 'age caveat off' },
    stateScoped.length
      ? { name: 'statewide', pass: STATEWIDE_RE.test(text), detail: `state-scoped: ${stateScoped.join(', ')}` }
      : { name: 'statewide', pass: null, detail: 'no state-scoped respiratory value' },
  ];
}
