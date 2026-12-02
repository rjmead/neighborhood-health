import type { SummaryInput } from '../snapshot/types.js';
import { templateSummary } from './template.js';
import type { SummaryOutput } from './validate.js';

/**
 * LLM providers for the AI summary. `LLM_MODE=fake` (default) uses FakeProvider: deterministic,
 * offline, free. `LLM_MODE=live` uses AnthropicProvider (src/summary/anthropic.ts), which costs money.
 */

export type LlmMode = 'fake' | 'live';
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export const DEFAULT_MODEL = 'claude-haiku-5-5';
export const DEFAULT_EFFORT: Effort = 'low';
export const DEFAULT_MAX_TOKENS = 2000;
export const FAKE_MODEL = 'fake-summarizer-1';

export interface LlmMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface LlmRequest {
  system: string;
  messages: LlmMessage[];
  /** The facts the messages were built from (the fake provider writes from these). */
  facts: SummaryInput;
}

export interface LlmResponse {
  /** The API's stop_reason ("end_turn", "refusal", "max_tokens", …). */
  stopReason: string;
  /** Parsed structured output; null when it did not match the schema. */
  output: SummaryOutput | null;
  refusalCategory?: string | null;
  usage: { inputTokens: number; outputTokens: number } | null;
}

/** A provider failure with a short, loggable reason (never contains secrets). */
export class LlmError extends Error {
  constructor(public readonly reason: string, options?: { cause?: unknown }) {
    super(reason, options);
    this.name = 'LlmError';
  }
}

export interface LlmProvider {
  readonly mode: LlmMode;
  readonly model: string;
  readonly effort: Effort;
  /** Throws LlmError (or anything else) on transport/API failure. */
  complete(req: LlmRequest): Promise<LlmResponse>;
}

/** Ways the fake can misbehave, for testing the retry and fallback paths. */
export type FakeFailure =
  | 'invented_number'
  | 'banned_phrase'
  | 'too_long'
  | 'too_many_highlights'
  | 'empty'
  | 'unparsed'
  | 'refusal'
  | 'max_tokens'
  | 'error';

/** Rough token estimate (about 4 characters per token). Labelled as an estimate wherever shown. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Deterministic offline provider. Writes a plausible summary from the facts (the template text,
 * reworded slightly so it is recognisably the "AI" path) that goes through the same validation as
 * a live answer. `failures` is consumed one per call: e.g. ['invented_number'] makes the first
 * call fail validation and the retry pass.
 */
export class FakeProvider implements LlmProvider {
  readonly mode = 'fake' as const;
  readonly model = FAKE_MODEL;
  readonly effort: Effort;
  calls = 0;
  readonly requests: LlmRequest[] = [];
  private readonly failures: FakeFailure[];

  constructor(opts: { failures?: FakeFailure[]; effort?: Effort } = {}) {
    this.failures = [...(opts.failures ?? [])];
    this.effort = opts.effort ?? DEFAULT_EFFORT;
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    this.calls++;
    this.requests.push(req);
    const failure = this.failures.shift();
    if (failure === 'error') throw new LlmError('fake provider error');
    const inputTokens = estimateTokens(req.system + req.messages.map((m) => m.content).join('\n'));
    const t = templateSummary(req.facts);
    let output: SummaryOutput | null = {
      paragraphs: t.paragraphs.map((p) => p.replace(/^Compared with /, 'Next to ')),
      highlights: t.highlights,
    };
    let stopReason = 'end_turn';
    let refusalCategory: string | null = null;
    switch (failure) {
      case 'invented_number':
        output.paragraphs[0] = `${output.paragraphs[0]} About 987654 adults live here.`;
        break;
      case 'banned_phrase':
        output.paragraphs[0] = `${output.paragraphs[0]} Residents should talk to your doctor about this.`;
        break;
      case 'too_long':
        output.paragraphs.push(Array.from({ length: 130 }, () => 'word').join(' '));
        break;
      case 'too_many_highlights':
        output.highlights = ['One stand-out', 'Two stand-out', 'Three stand-out', 'Four stand-out'];
        break;
      case 'empty':
        output = { paragraphs: [], highlights: [] };
        break;
      case 'unparsed':
        output = null;
        break;
      case 'refusal':
        output = null;
        stopReason = 'refusal';
        refusalCategory = 'fake';
        break;
      case 'max_tokens':
        output = null;
        stopReason = 'max_tokens';
        break;
    }
    const outputTokens = output ? estimateTokens(JSON.stringify(output)) : 0;
    return { stopReason, output, refusalCategory, usage: { inputTokens, outputTokens } };
  }
}

export interface LlmEnv {
  LLM_MODE?: string;
  LLM_MODEL?: string;
  LLM_EFFORT?: string;
  LLM_MAX_TOKENS?: string;
  ANTHROPIC_API_KEY?: string;
}

const EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

export function parseMode(raw: string | undefined): LlmMode {
  const v = (raw ?? '').trim().toLowerCase();
  if (v === '' || v === 'fake') return 'fake';
  if (v === 'live') return 'live';
  throw new Error(`LLM_MODE must be "fake" or "live" (got "${raw}").`);
}

export function parseEffort(raw: string | undefined): Effort {
  const v = (raw ?? '').trim().toLowerCase();
  if (v === '') return DEFAULT_EFFORT;
  if ((EFFORTS as string[]).includes(v)) return v as Effort;
  throw new Error(`LLM_EFFORT must be one of ${EFFORTS.join(', ')} (got "${raw}").`);
}

/**
 * Refuses live mode without a usable key. The key itself is never logged or included in errors.
 * The placeholder from .env.example starts with "sk-ant-fake".
 */
export function assertLiveKey(key: string | undefined): void {
  const k = (key ?? '').trim();
  if (!k) throw new Error('LLM_MODE=live but ANTHROPIC_API_KEY is not set. Set a real key or use LLM_MODE=fake.');
  if (k.startsWith('sk-ant-fake')) {
    throw new Error('LLM_MODE=live but ANTHROPIC_API_KEY is the fake placeholder. Set a real key or use LLM_MODE=fake.');
  }
}
