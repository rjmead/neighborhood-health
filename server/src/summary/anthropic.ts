import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import {
  DEFAULT_MAX_TOKENS,
  DEFAULT_MODEL,
  LlmError,
  assertLiveKey,
  type Effort,
  type LlmProvider,
  type LlmRequest,
  type LlmResponse,
} from './llm.js';

/** Structured output schema: the same shape as SnapshotSummary's text fields. */
export const SummarySchema = z.object({
  paragraphs: z.array(z.string()),
  highlights: z.array(z.string()),
});

export interface AnthropicProviderOptions {
  apiKey: string | undefined;
  model?: string;
  effort: Effort;
  maxTokens?: number;
  /** Milliseconds (TypeScript SDK unit). */
  timeoutMs?: number;
}

/**
 * Claude Haiku 5.5 via the official SDK, with structured output. Thinking is adaptive and on by
 * default on this model, so cost is controlled with output_config.effort; no temperature/top_p/
 * top_k, no thinking config, no prefill (all 400 on this model).
 * The client is only constructed here, i.e. only in live mode.
 */
export class AnthropicProvider implements LlmProvider {
  readonly mode = 'live' as const;
  readonly model: string;
  readonly effort: Effort;
  private readonly maxTokens: number;
  private readonly client: Anthropic;

  constructor(opts: AnthropicProviderOptions) {
    assertLiveKey(opts.apiKey);
    this.model = opts.model ?? DEFAULT_MODEL;
    this.effort = opts.effort;
    this.maxTokens = opts.maxTokens ?? DEFAULT_MAX_TOKENS;
    this.client = new Anthropic({ apiKey: opts.apiKey, timeout: opts.timeoutMs ?? 20_000, maxRetries: 1 });
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    let response;
    try {
      response = await this.client.messages.parse({
        model: this.model,
        max_tokens: this.maxTokens,
        system: req.system,
        messages: req.messages.map((m) => ({ role: m.role, content: m.content })),
        output_config: { format: zodOutputFormat(SummarySchema), effort: this.effort },
      });
    } catch (err) {
      throw new LlmError(describeError(err), { cause: err });
    }
    const usage = { inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens };
    const stopReason = response.stop_reason ?? 'unknown';
    if (stopReason !== 'end_turn') {
      return { stopReason, output: null, refusalCategory: response.stop_details?.category ?? null, usage };
    }
    return { stopReason, output: response.parsed_output ?? null, usage };
  }
}

/** Short reason for an SDK error, from its typed class (never from the message text). */
export function describeError(err: unknown): string {
  if (err instanceof Anthropic.APIConnectionTimeoutError) return 'timeout';
  if (err instanceof Anthropic.APIConnectionError) return 'connection_error';
  if (err instanceof Anthropic.AuthenticationError) return 'authentication_error (401)';
  if (err instanceof Anthropic.PermissionDeniedError) return 'permission_denied (403)';
  if (err instanceof Anthropic.NotFoundError) return 'not_found (404)';
  if (err instanceof Anthropic.BadRequestError) return 'bad_request (400)';
  if (err instanceof Anthropic.RateLimitError) return 'rate_limited (429)';
  if (err instanceof Anthropic.InternalServerError) return `server_error (${err.status})`;
  if (err instanceof Anthropic.APIError) return `api_error (${err.status ?? 'no status'})`;
  return 'unexpected_error';
}
