import { AnthropicProvider } from './anthropic.js';
import { DEFAULT_MAX_TOKENS, DEFAULT_MODEL, FakeProvider, parseEffort, parseMode, type LlmEnv, type LlmProvider } from './llm.js';

/**
 * Picks the provider from the environment: LLM_MODE=fake (default) or live. Live mode throws a
 * clear error when ANTHROPIC_API_KEY is missing or is the placeholder, so the server refuses to start.
 * Optional: LLM_MODEL (default claude-haiku-5-5), LLM_EFFORT (default low), LLM_MAX_TOKENS (default 2000).
 */
export function createProvider(env: LlmEnv = process.env): LlmProvider {
  const mode = parseMode(env.LLM_MODE);
  const effort = parseEffort(env.LLM_EFFORT);
  if (mode === 'fake') return new FakeProvider({ effort });
  const maxTokens = env.LLM_MAX_TOKENS ? Number(env.LLM_MAX_TOKENS) : DEFAULT_MAX_TOKENS;
  if (!Number.isInteger(maxTokens) || maxTokens < 256) throw new Error('LLM_MAX_TOKENS must be an integer ≥ 256.');
  return new AnthropicProvider({
    apiKey: env.ANTHROPIC_API_KEY,
    model: env.LLM_MODEL?.trim() || DEFAULT_MODEL,
    effort,
    maxTokens,
  });
}
