import type { SnapshotSummary, SummaryInput } from '../snapshot/types.js';

/**
 * Wording rules shared by the template summary (Phase 4) and the AI summary validator (Phase 5).
 * Matching is case-insensitive on word boundaries.
 */
export const BANNED_PHRASES: readonly string[] = [
  // advice
  'you should',
  'should',
  'consult',
  'talk to your doctor',
  'see a doctor',
  'recommend',
  'we suggest',
  'make sure',
  // causal claims
  'because',
  'due to',
  'caused by',
  'causes',
  'leads to',
  'as a result of',
  'driven by',
  // risk framing
  'risk of',
  'at risk',
];

/** Banned phrases found in the text (lower-cased, deduped). */
export function findBannedPhrases(text: string): string[] {
  const lower = text.toLowerCase();
  return BANNED_PHRASES.filter((p) => new RegExp(`\\b${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(lower));
}

/** Facts keys that are metadata, not facts: numbers in them may not be quoted in a summary. */
const IGNORED_KEYS = new Set(['generatedAt', 'fetchedAt', 'rule', 'description', 'summary', 'url']);

/** All numbers in a text, normalized ("05.40" → "5.4"). Signs are ignored ("-6.5" → "6.5"). */
export function numbersIn(text: string): string[] {
  return (text.match(/\d+(?:\.\d+)?/g) ?? []).map((n) => String(Number(n)));
}

/** Every number that appears anywhere in the facts (values and strings), minus metadata keys. */
export function factNumbers(facts: SummaryInput): Set<string> {
  const out = new Set<string>();
  const walk = (v: unknown): void => {
    if (typeof v === 'number') out.add(String(Math.abs(v)));
    else if (typeof v === 'string') for (const n of numbersIn(v)) out.add(n);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      for (const [k, child] of Object.entries(v)) if (!IGNORED_KEYS.has(k)) walk(child);
    }
  };
  walk(facts);
  return out;
}

/** Numbers in the summary that do not appear in the facts (should be empty). */
export function unknownNumbers(summary: Pick<SnapshotSummary, 'paragraphs' | 'highlights'>, facts: SummaryInput): string[] {
  const known = factNumbers(facts);
  const text = [...summary.paragraphs, ...summary.highlights].join('\n');
  return [...new Set(numbersIn(text))].filter((n) => !known.has(n));
}

export function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}
