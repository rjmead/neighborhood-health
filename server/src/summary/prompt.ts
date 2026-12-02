import type { SummaryInput } from '../snapshot/types.js';

/**
 * The AI summary prompt. Bump PROMPT_VERSION whenever SYSTEM_PROMPT, the facts shape sent to the
 * model or the retry message changes: it is part of the summary cache key, so old summaries stop
 * being served. The system prompt has no timestamps or per-request data, so it can be prompt-cached.
 */
export const PROMPT_VERSION = 'summary-v1';

export const SYSTEM_PROMPT = `You explain public health statistics in plain language for a general audience. You will receive a JSON object of facts about one US ZIP code: CDC PLACES estimates for adults compared with the state (or US) average, registered health care providers, and current flu, COVID-19 and RSV activity from CDC emergency department data. Write a short, neutral summary of those facts.

Rules:
1. Use only the facts in the JSON. Every number you write must appear in the JSON exactly as given (same digits and decimals). Do not compute new numbers: no differences, ratios, percentages of percentages, rankings or counts of your own. Writing no number at all is fine.
2. Do not give advice or tell anyone what to do. Never use the words "should", "recommend", "consult", "make sure" or "we suggest".
3. Do not make causal claims or guess at reasons. Never use "because", "due to", "caused by", "causes", "leads to", "as a result of" or "driven by".
4. Do not use risk framing: never write "risk of" or "at risk".
5. Describe each measure with flag "higher" or "lower" as higher or lower than the average named in its comparedTo field ("state" means the state average, "us" means the US average). Measures with flag "similar" are similar to that average; you may group them in one short phrase. Do not call a measure higher or lower unless its flag says so. Refer to measures by their label (for example "high blood pressure" or "annual checkup"). For a measure whose higherMeans is "better" (such as annual checkup), describe it as more or fewer adults, not as better or worse.
6. If ageCaveat.on is true, say that some differences may partly reflect a younger adult population, since these estimates are not age-adjusted. For example: "Some differences may partly reflect a younger adult population; the estimates are not age-adjusted."
7. If measuresStatus is "unavailable", say that no PLACES health estimates exist for this ZIP and do not describe any measures.
8. Mention current respiratory activity in one or two sentences, with the CDC level and trend words as given. If an illness has scope "state", say the value is statewide (for the whole state), not for the county. If any level is "High" or "Very High", mention it. If respiratory status is "unavailable", say current respiratory data is not available.
9. Keep a neutral, factual tone. No alarm words, no praise, no judgments such as "good", "bad", "healthy" or "unhealthy".
10. Output: "paragraphs" is 1 or 2 short paragraphs with at most 120 words in total. "highlights" is 0 to 3 short stand-out facts (each under 20 words), picking the largest flagged differences and any High or Very High respiratory activity. Do not repeat a disclaimer: the page already shows one.`;

/** Facts keys that are metadata, not facts, and are left out of the prompt and the cache key. */
const PROMPT_IGNORED_KEYS = new Set(['generatedAt', 'fetchedAt', 'rule', 'description', 'url', 'summary', 'sources']);

/**
 * The facts as the model sees them: metadata removed (timestamps, rule text, URLs, the sources
 * list whose "fetched" date changes daily) and object keys sorted, so the same facts always give
 * the same string. Used for the user message and the cache key.
 */
export function canonicalFacts(facts: SummaryInput): unknown {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v).sort()) if (!PROMPT_IGNORED_KEYS.has(k)) out[k] = walk((v as Record<string, unknown>)[k]);
      return out;
    }
    return v;
  };
  return walk(facts);
}

/** The first user message: the compact canonical facts JSON. */
export function factsMessage(facts: SummaryInput): string {
  return `Facts JSON:\n${JSON.stringify(canonicalFacts(facts))}`;
}

/** The follow-up user message for the single retry, naming what failed. */
export function retryMessage(reasons: string[]): string {
  return (
    `Your summary failed these checks:\n${reasons.map((r) => `- ${r}`).join('\n')}\n` +
    'Write the summary again from the same facts JSON, following every rule. Fix each problem listed above.'
  );
}
