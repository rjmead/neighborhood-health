import type { SummaryInput } from '../snapshot/types.js';
import { findBannedPhrases, unknownNumbers, wordCount } from './rules.js';

/** What a summarizer (AI or fake) returns before validation. */
export interface SummaryOutput {
  paragraphs: string[];
  highlights: string[];
}

export const MAX_WORDS = 120;
export const MAX_PARAGRAPHS = 3;
export const MAX_HIGHLIGHTS = 3;
export const MAX_HIGHLIGHT_WORDS = 25;

/**
 * Checks an AI summary against the shared wording rules (src/summary/rules.ts). Returns the
 * failure reasons, written so they can be sent back to the model in the retry; empty = valid.
 */
export function validateSummary(out: SummaryOutput, facts: SummaryInput): string[] {
  const reasons: string[] = [];
  const paragraphs = out.paragraphs.map((p) => p.trim());
  const highlights = out.highlights.map((h) => h.trim());
  if (!paragraphs.length || paragraphs.every((p) => !p)) reasons.push('paragraphs is empty: write 1 or 2 paragraphs');
  else if (paragraphs.some((p) => !p)) reasons.push('a paragraph is an empty string');
  if (paragraphs.length > MAX_PARAGRAPHS) reasons.push(`too many paragraphs (${paragraphs.length}); write 1 or 2`);
  const words = wordCount(paragraphs.join(' '));
  if (words > MAX_WORDS) reasons.push(`paragraphs have ${words} words; the limit is ${MAX_WORDS}`);
  if (highlights.length > MAX_HIGHLIGHTS) reasons.push(`${highlights.length} highlights; the limit is ${MAX_HIGHLIGHTS}`);
  if (highlights.some((h) => !h)) reasons.push('a highlight is an empty string');
  if (highlights.some((h) => wordCount(h) > MAX_HIGHLIGHT_WORDS)) reasons.push(`a highlight is longer than ${MAX_HIGHLIGHT_WORDS} words`);
  const unknown = unknownNumbers({ paragraphs, highlights }, facts);
  if (unknown.length) reasons.push(`numbers not in the facts JSON: ${unknown.join(', ')} (use only numbers given in the facts)`);
  const banned = findBannedPhrases([...paragraphs, ...highlights].join('\n'));
  if (banned.length) reasons.push(`banned phrases: ${banned.map((b) => `"${b}"`).join(', ')}`);
  return reasons;
}
