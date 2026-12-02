import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { Db } from '../db.js';
import type { SnapshotSummary, SummaryInput } from '../snapshot/types.js';
import type { Cache } from '../sources/cache.js';
import { LlmError, type LlmMessage, type LlmProvider } from './llm.js';
import { PROMPT_VERSION, SYSTEM_PROMPT, canonicalFacts, factsMessage, retryMessage } from './prompt.js';
import { templateSummary } from './template.js';
import { validateSummary, type SummaryOutput } from './validate.js';

/** AI summaries are kept 7 days; a new respiratory week or data release changes the key anyway. */
export const SUMMARY_TTL_SECONDS = 7 * 24 * 3600;
/** A fallback after invalid output or a refusal is kept 1 day, so a bad case isn't re-billed on every view. */
export const FALLBACK_TTL_SECONDS = 24 * 3600;
export const MAX_ATTEMPTS = 2;

export type CallOutcome = 'pass' | 'invalid' | 'refusal' | 'error' | 'fallback';

export interface AttemptLog {
  attempt: number;
  outcome: CallOutcome;
  reasons: string[];
  inputTokens: number | null;
  outputTokens: number | null;
  latencyMs: number;
}

export interface SummarizeResult {
  summary: SnapshotSummary;
  fromCache: boolean;
  /** Provider attempts made for this request (empty on a cache hit). */
  attempts: AttemptLog[];
}

export interface SummarizerDeps {
  db: Db;
  cache: Cache;
  provider: LlmProvider;
  now?: () => Date;
  log?: (msg: string, data: Record<string, unknown>) => void;
}

/**
 * Cache key: hash of prompt version + model + effort + the canonical facts (no timestamps, rule
 * text, URLs or sources list). The ZIP is in the clear for debugging.
 */
export function summaryCacheKey(facts: SummaryInput, provider: Pick<LlmProvider, 'model' | 'effort'>): string {
  const hash = createHash('sha256')
    .update(JSON.stringify([PROMPT_VERSION, provider.model, provider.effort, canonicalFacts(facts)]))
    .digest('hex')
    .slice(0, 32);
  return `ai-summary:${facts.zip}:${hash}`;
}

/**
 * Code computes, AI explains: asks the provider for a summary of the facts, validates it with the
 * shared wording rules, retries once with the failure reasons, and falls back to the template.
 * Every attempt (and every fallback) is logged to the llm_call table.
 */
export class Summarizer {
  private readonly inflight = new Map<string, Promise<SummarizeResult>>();
  private readonly now: () => Date;

  constructor(private readonly deps: SummarizerDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  get provider(): LlmProvider {
    return this.deps.provider;
  }

  async summarize(facts: SummaryInput): Promise<SummarizeResult> {
    const key = summaryCacheKey(facts, this.deps.provider);
    const hit = this.deps.cache.get<SnapshotSummary>(key);
    if (hit) return { summary: hit.value, fromCache: true, attempts: [] };
    const pending = this.inflight.get(key);
    if (pending) return pending;
    const p = this.generate(facts, key).finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  private async generate(facts: SummaryInput, key: string): Promise<SummarizeResult> {
    const { provider } = this.deps;
    const first: LlmMessage = { role: 'user', content: factsMessage(facts) };
    let messages: LlmMessage[] = [first];
    const attempts: AttemptLog[] = [];
    let fallbackReason = '';
    let cacheFallback = true;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const at = this.now();
      const t0 = performance.now();
      let res;
      try {
        res = await provider.complete({ system: SYSTEM_PROMPT, messages, facts });
      } catch (err) {
        // The SDK already retried once; don't retry again, don't cache (it may be transient).
        const reason = err instanceof LlmError ? err.reason : 'unexpected_error';
        attempts.push(this.record(facts.zip, at, { attempt, outcome: 'error', reasons: [reason], inputTokens: null, outputTokens: null, latencyMs: elapsed(t0) }));
        fallbackReason = `error: ${reason}`;
        cacheFallback = false;
        break;
      }
      const base = { attempt, inputTokens: res.usage?.inputTokens ?? null, outputTokens: res.usage?.outputTokens ?? null, latencyMs: elapsed(t0) };

      if (res.stopReason === 'refusal') {
        const reason = `refusal${res.refusalCategory ? ` (${res.refusalCategory})` : ''}`;
        attempts.push(this.record(facts.zip, at, { ...base, outcome: 'refusal', reasons: [reason] }));
        fallbackReason = reason;
        // Retry the same request once: a refusal on public statistics is most likely a false positive.
        continue;
      }

      let reasons: string[];
      let output: SummaryOutput | null = null;
      if (res.stopReason !== 'end_turn') {
        reasons = [res.stopReason === 'max_tokens' ? 'the answer was cut off (max_tokens); keep it shorter' : `unexpected stop_reason ${res.stopReason}`];
      } else if (!res.output) {
        reasons = ['the answer did not match the JSON schema {paragraphs: string[], highlights: string[]}'];
      } else {
        output = res.output;
        reasons = validateSummary(output, facts);
      }

      if (!reasons.length && output) {
        attempts.push(this.record(facts.zip, at, { ...base, outcome: 'pass', reasons: [] }));
        const summary: SnapshotSummary = {
          source: 'ai',
          paragraphs: output.paragraphs.map((p) => p.trim()),
          highlights: output.highlights.map((h) => h.trim()),
        };
        this.deps.cache.set(key, summary, SUMMARY_TTL_SECONDS);
        return { summary, fromCache: false, attempts };
      }

      attempts.push(this.record(facts.zip, at, { ...base, outcome: 'invalid', reasons }));
      fallbackReason = `invalid: ${reasons.join('; ')}`;
      messages = output
        ? [first, { role: 'assistant', content: JSON.stringify(output) }, { role: 'user', content: retryMessage(reasons) }]
        : [first, { role: 'user', content: retryMessage(reasons) }];
    }

    const summary: SnapshotSummary = { ...templateSummary(facts), fallbackReason };
    this.record(facts.zip, this.now(), {
      attempt: attempts.length,
      outcome: 'fallback',
      reasons: [fallbackReason],
      inputTokens: null,
      outputTokens: null,
      latencyMs: attempts.reduce((s, a) => s + a.latencyMs, 0),
    });
    if (cacheFallback) this.deps.cache.set(key, summary, FALLBACK_TTL_SECONDS);
    return { summary, fromCache: false, attempts };
  }

  private record(zip: string, at: Date, a: AttemptLog): AttemptLog {
    const { provider } = this.deps;
    this.deps.db
      .prepare(
        `INSERT INTO llm_call (at, zip, mode, model, prompt_version, attempt, input_tokens, output_tokens, latency_ms, outcome, reasons)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        at.toISOString(),
        zip,
        provider.mode,
        provider.model,
        PROMPT_VERSION,
        a.attempt,
        a.inputTokens,
        a.outputTokens,
        a.latencyMs,
        a.outcome,
        a.outcome === 'pass' ? null : JSON.stringify(a.reasons),
      );
    this.deps.log?.('llm_call', {
      zip,
      mode: provider.mode,
      model: provider.model,
      attempt: a.attempt,
      outcome: a.outcome,
      inputTokens: a.inputTokens,
      outputTokens: a.outputTokens,
      latencyMs: a.latencyMs,
      ...(a.reasons.length ? { reasons: a.reasons } : {}),
    });
    return a;
  }
}

function elapsed(t0: number): number {
  return Math.round(performance.now() - t0);
}
