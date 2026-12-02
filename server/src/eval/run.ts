/**
 * AI summary eval: `npm run eval` (fake provider, offline, free) or `npm run eval -- --live`
 * (Claude Haiku 5.5, costs money: run only with the user's explicit go-ahead).
 *
 * Reads the captured facts in server/test/fixtures/eval/, runs the real Summarizer (validator,
 * retry, fallback) against a fresh in-memory DB (so nothing is served from cache), checks each
 * final summary and prints pass rates, per-check failures, retries, fallbacks, tokens and latency.
 * Exit code 1 when the eval fails.
 */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { SummaryInput } from '../snapshot/types.js';
import { openDb } from '../db.js';
import { Cache } from '../sources/cache.js';
import { Summarizer, MAX_ATTEMPTS, type AttemptLog } from '../summary/ai.js';
import { DEFAULT_MAX_TOKENS, DEFAULT_MODEL, estimateTokens, type LlmProvider } from '../summary/llm.js';
import { PROMPT_VERSION, SYSTEM_PROMPT, factsMessage, retryMessage } from '../summary/prompt.js';
import { createProvider } from '../summary/provider.js';
import { CHECK_NAMES, runChecks, type CheckName, type CheckResult } from './checks.js';
import { loadEvalFixture } from './fixture.js';
import { EVAL_ZIPS } from './zips.js';

/** Claude Haiku 5.5 list prices, USD per million tokens (prompts up to 100K tokens). */
export const PRICE_PER_MTOK = { input: 0.1, output: 0.5 };
/** Checks that must pass for every summary; the rest need ≥ 90% of applicable ZIPs. */
const HARD_CHECKS: CheckName[] = ['unknownNumbers', 'bannedPhrases', 'words', 'highlights'];
const SOFT_TARGET = 0.9;

const live = process.argv.includes('--live');

function makeProvider(): LlmProvider {
  if (!live) return createProvider({ LLM_MODE: 'fake' });
  const envPath = fileURLToPath(new URL('../../../.env', import.meta.url));
  if (existsSync(envPath)) process.loadEnvFile(envPath);
  return createProvider({ ...process.env, LLM_MODE: 'live' });
}

interface CaseResult {
  zip: string;
  skipped?: string;
  source?: 'ai' | 'template';
  fallbackReason?: string;
  attempts: AttemptLog[];
  checks: CheckResult[];
}

/** Rough pre-run cost estimate from local character counts (≈ 4 chars per token). */
function estimateLiveCost(cases: SummaryInput[]) {
  const sys = estimateTokens(SYSTEM_PROMPT);
  let in1 = 0;
  let in2 = 0;
  for (const f of cases) {
    const first = sys + estimateTokens(factsMessage(f)) + 10;
    in1 += first;
    // Retry = first request + the previous answer (~250 tokens) + the retry message.
    in2 += first + 250 + estimateTokens(retryMessage(['a typical failure reason, about this long']));
  }
  const typicalOut = 600; // visible JSON (~200) + low-effort thinking: an assumption, not measured
  const typical = (in1 * PRICE_PER_MTOK.input + cases.length * typicalOut * PRICE_PER_MTOK.output) / 1e6;
  const worst = ((in1 + in2) * PRICE_PER_MTOK.input + cases.length * MAX_ATTEMPTS * DEFAULT_MAX_TOKENS * PRICE_PER_MTOK.output) / 1e6;
  return { sys, in1, in2, typical, worst, n: cases.length };
}

const provider = makeProvider();
const db = openDb(':memory:');
const summarizer = new Summarizer({ db, cache: new Cache(db), provider });
const results: CaseResult[] = [];
const summarized: SummaryInput[] = [];

console.log(`AI summary eval · ${provider.mode} mode · model ${provider.model} · effort ${provider.effort} · prompt ${PROMPT_VERSION}\n`);

for (const { zip } of EVAL_ZIPS) {
  const fx = loadEvalFixture(zip);
  if (fx.status === 'no_zcta') {
    results.push({ zip, skipped: 'no_zcta', attempts: [], checks: [] });
    console.log(`${zip}  SKIP  no_zcta (correct: no snapshot, no summary)`);
    continue;
  }
  summarized.push(fx.facts);
  const r = await summarizer.summarize(fx.facts);
  const checks = runChecks(r.summary, fx.facts);
  results.push({ zip, source: r.summary.source, fallbackReason: r.summary.fallbackReason, attempts: r.attempts, checks });
  const failed = checks.filter((c) => c.pass === false);
  const tag = failed.length ? 'FAIL' : 'PASS';
  console.log(
    `${zip}  ${tag}  source=${r.summary.source}  attempts=${r.attempts.filter((a) => a.outcome !== 'fallback').length}` +
      (failed.length ? `  failed: ${failed.map((c) => `${c.name} (${c.detail})`).join('; ')}` : '') +
      (r.summary.fallbackReason ? `  fallback: ${r.summary.fallbackReason}` : ''),
  );
  if (live || process.argv.includes('--show')) {
    for (const p of r.summary.paragraphs) console.log(`      ${p}`);
    for (const h of r.summary.highlights) console.log(`      • ${h}`);
  }
}

// ---- report ----
const done = results.filter((r) => !r.skipped);
const skipped = results.filter((r) => r.skipped);
const zipPass = done.filter((r) => r.checks.every((c) => c.pass !== false));
console.log(`\nSummaries: ${done.length}  ·  skipped (no_zcta, expected): ${skipped.map((r) => r.zip).join(', ') || 'none'}`);
console.log(`ZIPs passing every check: ${zipPass.length}/${done.length} (${pct(zipPass.length, done.length)})`);

console.log('\nPer check (pass / applicable):');
let ok = skipped.every((r) => r.zip === '48106') && skipped.length === 1;
for (const name of CHECK_NAMES) {
  const applicable = done.map((r) => r.checks.find((c) => c.name === name)!).filter((c) => c.pass !== null);
  const passed = applicable.filter((c) => c.pass).length;
  const hard = HARD_CHECKS.includes(name);
  const checkOk = hard ? passed === applicable.length : applicable.length === 0 || passed / applicable.length >= SOFT_TARGET;
  if (!checkOk) ok = false;
  const failing = done.filter((r) => r.checks.find((c) => c.name === name)?.pass === false).map((r) => r.zip);
  console.log(
    `  ${name.padEnd(15)} ${String(passed).padStart(2)}/${String(applicable.length).padEnd(2)} ${hard ? '(must be all)' : `(target ≥ ${SOFT_TARGET * 100}%)`}` +
      `${checkOk ? '' : '  ← FAIL'}${failing.length ? `  failing: ${failing.join(', ')}` : ''}`,
  );
}

const attempts = done.flatMap((r) => r.attempts.filter((a) => a.outcome !== 'fallback'));
const retries = done.filter((r) => r.attempts.filter((a) => a.outcome !== 'fallback').length > 1);
const fallbacks = done.filter((r) => r.source === 'template');
const aiFirstTry = done.filter((r) => r.attempts[0]?.outcome === 'pass').length;
console.log(`\nAI summaries: ${done.length - fallbacks.length}/${done.length}  ·  passed validation on the first try: ${aiFirstTry}/${done.length}`);
console.log(`Retries: ${retries.length}${retries.length ? ` (${retries.map((r) => r.zip).join(', ')})` : ''}`);
console.log(`Fallbacks to the template: ${fallbacks.length}${fallbacks.length ? ` (${fallbacks.map((r) => `${r.zip}: ${r.fallbackReason}`).join('; ')})` : ''}`);
const invalidReasons = attempts.filter((a) => a.outcome !== 'pass').flatMap((a) => a.reasons);
if (invalidReasons.length) console.log(`Failed attempts' reasons:\n${invalidReasons.map((r) => `  - ${r}`).join('\n')}`);

const inTok = attempts.reduce((s, a) => s + (a.inputTokens ?? 0), 0);
const outTok = attempts.reduce((s, a) => s + (a.outputTokens ?? 0), 0);
const lat = attempts.map((a) => a.latencyMs).sort((a, b) => a - b);
console.log(
  `\nCalls: ${attempts.length}  ·  tokens in/out: ${inTok}/${outTok}${provider.mode === 'fake' ? ' (fake: ~chars/4 estimates)' : ''}` +
    `  ·  latency median ${lat[Math.floor(lat.length / 2)] ?? 0} ms, max ${lat.at(-1) ?? 0} ms`,
);
if (provider.mode === 'live') {
  const cost = (inTok * PRICE_PER_MTOK.input + outTok * PRICE_PER_MTOK.output) / 1e6;
  console.log(`Cost: $${cost.toFixed(4)} (Haiku 5.5 at $${PRICE_PER_MTOK.input}/$${PRICE_PER_MTOK.output} per MTok)`);
} else {
  const e = estimateLiveCost(summarized);
  console.log(
    `\nEstimated live cost (ESTIMATE: ~4 chars/token, ${DEFAULT_MODEL} at $${PRICE_PER_MTOK.input}/$${PRICE_PER_MTOK.output} per MTok, effort ${provider.effort}):` +
      `\n  system prompt ≈ ${e.sys} tokens; first-attempt input ≈ ${e.in1} tokens over ${e.n} ZIPs (≈ ${Math.round(e.in1 / e.n)} each)` +
      `\n  typical (1 attempt each, ~600 output tokens incl. thinking): ≈ $${e.typical.toFixed(4)}` +
      `\n  worst case (2 attempts each, every attempt hits max_tokens ${DEFAULT_MAX_TOKENS}): ≈ $${e.worst.toFixed(4)}` +
      `\n  Live run (only with the user's go-ahead): LLM_MODE is ignored; put a real ANTHROPIC_API_KEY in .env, then  npm run eval -- --live`,
  );
}

console.log(`\nEval ${ok ? 'PASSED' : 'FAILED'}`);
db.close();
process.exit(ok ? 0 : 1);

function pct(a: number, b: number): string {
  return b ? `${Math.round((100 * a) / b)}%` : 'n/a';
}
