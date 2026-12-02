import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/api.js';
import { loadMeasures, loadSources } from '../src/config.js';
import type { Db } from '../src/db.js';
import { buildSnapshot } from '../src/snapshot/build.js';
import type { SnapshotFacts, SummaryInput } from '../src/snapshot/types.js';
import { Cache } from '../src/sources/cache.js';
import { Summarizer, summaryCacheKey } from '../src/summary/ai.js';
import { AnthropicProvider, describeError } from '../src/summary/anthropic.js';
import { FakeProvider, assertLiveKey, type FakeFailure } from '../src/summary/llm.js';
import { PROMPT_VERSION, SYSTEM_PROMPT, canonicalFacts, factsMessage } from '../src/summary/prompt.js';
import { createProvider } from '../src/summary/provider.js';
import { templateSummary } from '../src/summary/template.js';
import { validateSummary } from '../src/summary/validate.js';
import { FIXED_NOW, fakeFetchJson, fixtureDb } from './helpers/fixture-app.js';
import Anthropic from '@anthropic-ai/sdk';

const sources = loadSources();
const measures = loadMeasures();

let db: Db;
const facts: Record<string, SummaryInput> = {};

beforeAll(async () => {
  db = fixtureDb();
  for (const zip of ['48104', '10025', '59317', '42223']) {
    const r = await buildSnapshot(zip, { db, sources, measures, fetchJson: fakeFetchJson().fetchJson, now: () => FIXED_NOW });
    if (r.status !== 'ok') throw new Error(`no facts for ${zip}`);
    const { summary: _s, ...rest } = r.facts;
    facts[zip] = rest;
  }
});
afterAll(() => db.close());

function summarizer(failures: FakeFailure[] = []) {
  const provider = new FakeProvider({ failures });
  const cache = new Cache(db, () => FIXED_NOW.getTime());
  db.exec('DELETE FROM cache; DELETE FROM llm_call;');
  return { s: new Summarizer({ db, cache, provider, now: () => FIXED_NOW }), provider };
}

const rows = () =>
  db.prepare('SELECT zip, mode, model, prompt_version, attempt, outcome, reasons, input_tokens, output_tokens FROM llm_call ORDER BY id').all() as {
    zip: string;
    mode: string;
    model: string;
    prompt_version: string;
    attempt: number;
    outcome: string;
    reasons: string | null;
    input_tokens: number | null;
    output_tokens: number | null;
  }[];

describe('provider selection and the live-mode key guard', () => {
  it('defaults to the fake provider', () => {
    expect(createProvider({}).mode).toBe('fake');
    expect(createProvider({ LLM_MODE: 'fake', ANTHROPIC_API_KEY: 'sk-ant-fake-x' }).mode).toBe('fake');
    expect(createProvider({ LLM_EFFORT: 'medium' }).effort).toBe('medium');
    expect(createProvider({}).effort).toBe('low');
  });

  it('rejects unknown modes and efforts', () => {
    expect(() => createProvider({ LLM_MODE: 'real' })).toThrow(/LLM_MODE must be/);
    expect(() => createProvider({ LLM_EFFORT: 'extreme' })).toThrow(/LLM_EFFORT must be/);
  });

  it('refuses live mode with a missing or placeholder key, without echoing the key', () => {
    expect(() => createProvider({ LLM_MODE: 'live' })).toThrow(/not set/);
    expect(() => createProvider({ LLM_MODE: 'live', ANTHROPIC_API_KEY: '  ' })).toThrow(/not set/);
    const placeholder = 'sk-ant-fake-0000-not-a-real-key';
    try {
      createProvider({ LLM_MODE: 'live', ANTHROPIC_API_KEY: placeholder });
      expect.unreachable();
    } catch (err) {
      expect((err as Error).message).toMatch(/placeholder/);
      expect((err as Error).message).not.toContain(placeholder);
    }
    expect(() => assertLiveKey('sk-ant-fake')).toThrow();
  });

  it('builds the live provider (no request is made) with Haiku 5.5 and low effort', () => {
    const p = createProvider({ LLM_MODE: 'live', ANTHROPIC_API_KEY: 'sk-ant-api03-test-not-used' });
    expect(p).toBeInstanceOf(AnthropicProvider);
    expect(p.model).toBe('claude-haiku-5-5');
    expect(p.effort).toBe('low');
  });

  it('maps SDK error classes to short reasons', () => {
    const headers = new Headers();
    expect(describeError(new Anthropic.RateLimitError(429, undefined, 'x', headers))).toBe('rate_limited (429)');
    expect(describeError(new Anthropic.APIConnectionTimeoutError())).toBe('timeout');
    expect(describeError(new Error('boom'))).toBe('unexpected_error');
  });
});

describe('prompt', () => {
  it('has a version and a stable system prompt (no dates or per-request data)', () => {
    expect(PROMPT_VERSION).toMatch(/^summary-v\d+$/);
    expect(SYSTEM_PROMPT).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(SYSTEM_PROMPT).toMatch(/comparedTo/);
    expect(SYSTEM_PROMPT).toMatch(/120 words/);
  });

  it('sends compact canonical facts without metadata', () => {
    const msg = factsMessage(facts['48104']!);
    expect(msg).not.toMatch(/generatedAt|fetchedAt|"sources"|"rule"|"description"|https?:/);
    expect(msg).toContain('"ageCaveat"');
    expect(msg).not.toContain('\n  ');
  });

  it('ignores timestamps and key order in the cache key, but not facts, model or effort', () => {
    const f = facts['48104']!;
    const p = { model: 'm', effort: 'low' as const };
    const later = { ...f, generatedAt: '2030-01-01T00:00:00.000Z' };
    expect(summaryCacheKey(later, p)).toBe(summaryCacheKey(f, p));
    expect(JSON.stringify(canonicalFacts({ ...f }))).toBe(JSON.stringify(canonicalFacts(JSON.parse(JSON.stringify(f)) as SummaryInput)));
    expect(summaryCacheKey(f, { ...p, effort: 'medium' })).not.toBe(summaryCacheKey(f, p));
    expect(summaryCacheKey(f, { ...p, model: 'other' })).not.toBe(summaryCacheKey(f, p));
    if (f.respiratory.status !== 'ok') throw new Error('expected respiratory');
    const newWeek = { ...f, respiratory: { ...f.respiratory, weekEnd: '2026-11-28' } };
    expect(summaryCacheKey(newWeek, p)).not.toBe(summaryCacheKey(f, p));
    expect(summaryCacheKey(f, p)).toMatch(/^ai-summary:48104:[0-9a-f]{32}$/);
  });
});

describe('validateSummary', () => {
  const f = () => facts['48104']!;
  const ok = () => {
    const t = templateSummary(f());
    return { paragraphs: t.paragraphs, highlights: t.highlights };
  };

  it('accepts the template text', () => {
    expect(validateSummary(ok(), f())).toEqual([]);
  });

  it('flags invented numbers, banned phrases, length, highlight count and empty output', () => {
    expect(validateSummary({ ...ok(), paragraphs: ['About 987654 adults and 33.3% here.'] }, f())[0]).toMatch(/numbers not in the facts JSON: 987654, 33.3/);
    expect(validateSummary({ ...ok(), paragraphs: ['You should see a doctor because of this.'] }, f()).join()).toMatch(/"you should".*"because"/);
    expect(validateSummary({ ...ok(), highlights: ['There is a higher risk of diabetes.'] }, f()).join()).toMatch(/"risk of"/);
    expect(validateSummary({ ...ok(), paragraphs: [Array(121).fill('w').join(' ')] }, f()).join()).toMatch(/121 words/);
    expect(validateSummary({ ...ok(), paragraphs: [Array(120).fill('w').join(' ')] }, f())).toEqual([]);
    expect(validateSummary({ ...ok(), highlights: ['a', 'b', 'c', 'd'] }, f()).join()).toMatch(/4 highlights/);
    expect(validateSummary({ paragraphs: [], highlights: [] }, f()).join()).toMatch(/paragraphs is empty/);
    expect(validateSummary({ paragraphs: ['  '], highlights: [] }, f()).join()).toMatch(/paragraphs is empty/);
    expect(validateSummary({ paragraphs: ['Fine.', ''], highlights: [] }, f()).join()).toMatch(/empty string/);
  });
});

describe('Summarizer', () => {
  it('passes on the first try and returns source "ai"', async () => {
    const { s, provider } = summarizer();
    const r = await s.summarize(facts['48104']!);
    expect(r.summary.source).toBe('ai');
    expect(r.summary.fallbackReason).toBeUndefined();
    expect(r.attempts.map((a) => a.outcome)).toEqual(['pass']);
    expect(provider.calls).toBe(1);
    expect(provider.requests[0]!.system).toBe(SYSTEM_PROMPT);
  });

  it.each<FakeFailure>(['invented_number', 'banned_phrase', 'too_long', 'too_many_highlights', 'empty', 'unparsed', 'max_tokens'])(
    'retries once after %s and passes',
    async (failure) => {
      const { s, provider } = summarizer([failure]);
      const r = await s.summarize(facts['48104']!);
      expect(r.summary.source).toBe('ai');
      expect(provider.calls).toBe(2);
      expect(r.attempts.map((a) => a.outcome)).toEqual(['invalid', 'pass']);
      // The retry tells the model what failed.
      const retry = provider.requests[1]!.messages;
      expect(retry[0]!.content).toBe(provider.requests[0]!.messages[0]!.content);
      expect(retry.at(-1)!.role).toBe('user');
      expect(retry.at(-1)!.content).toMatch(/failed these checks/);
      expect(retry.at(-1)!.content).toContain(r.attempts[0]!.reasons[0]!);
    },
  );

  it('falls back to the template after two invalid answers', async () => {
    const { s, provider } = summarizer(['invented_number', 'banned_phrase']);
    const r = await s.summarize(facts['48104']!);
    expect(provider.calls).toBe(2);
    expect(r.summary).toMatchObject({ ...templateSummary(facts['48104']!), source: 'template' });
    expect(r.summary.fallbackReason).toMatch(/^invalid: banned phrases: "should"/);
    expect(rows().map((x) => [x.attempt, x.outcome])).toEqual([
      [1, 'invalid'],
      [2, 'invalid'],
      [2, 'fallback'],
    ]);
  });

  it('falls back after two refusals', async () => {
    const { s, provider } = summarizer(['refusal', 'refusal']);
    const r = await s.summarize(facts['10025']!);
    expect(provider.calls).toBe(2);
    expect(r.summary.source).toBe('template');
    expect(r.summary.fallbackReason).toBe('refusal (fake)');
    expect(rows().map((x) => x.outcome)).toEqual(['refusal', 'refusal', 'fallback']);
  });

  it('retries a single refusal with the same request', async () => {
    const { s, provider } = summarizer(['refusal']);
    const r = await s.summarize(facts['10025']!);
    expect(r.summary.source).toBe('ai');
    expect(provider.requests[1]!.messages).toEqual(provider.requests[0]!.messages);
  });

  it('falls back on a thrown error without retrying or caching', async () => {
    const { s, provider } = summarizer(['error']);
    const r = await s.summarize(facts['59317']!);
    expect(provider.calls).toBe(1);
    expect(r.summary.source).toBe('template');
    expect(r.summary.fallbackReason).toBe('error: fake provider error');
    expect(rows().map((x) => x.outcome)).toEqual(['error', 'fallback']);
    const again = await s.summarize(facts['59317']!);
    expect(again.fromCache).toBe(false);
    expect(again.summary.source).toBe('ai');
    expect(provider.calls).toBe(2);
  });

  it('serves a cache hit without a second provider call', async () => {
    const { s, provider } = summarizer();
    const a = await s.summarize(facts['42223']!);
    const b = await s.summarize({ ...facts['42223']!, generatedAt: '2026-12-02T00:00:00.000Z' });
    expect(provider.calls).toBe(1);
    expect(b.fromCache).toBe(true);
    expect(b.summary).toEqual(a.summary);
    expect(rows()).toHaveLength(1);
  });

  it('shares one provider call between concurrent requests', async () => {
    const { s, provider } = summarizer();
    await Promise.all([s.summarize(facts['48104']!), s.summarize(facts['48104']!)]);
    expect(provider.calls).toBe(1);
  });

  it('writes llm_call rows with mode, model, prompt version and tokens', async () => {
    const { s } = summarizer(['too_long']);
    await s.summarize(facts['48104']!);
    const r = rows();
    expect(r).toHaveLength(2);
    expect(r[0]).toMatchObject({ zip: '48104', mode: 'fake', model: 'fake-summarizer-1', prompt_version: PROMPT_VERSION, attempt: 1, outcome: 'invalid' });
    expect(JSON.parse(r[0]!.reasons!)[0]).toMatch(/words; the limit is 120/);
    expect(r[1]).toMatchObject({ attempt: 2, outcome: 'pass', reasons: null });
    expect(r[1]!.input_tokens).toBeGreaterThan(r[0]!.input_tokens!);
    expect(r[1]!.output_tokens).toBeGreaterThan(0);
  });
});

describe('GET /api/snapshot/:zip/summary', () => {
  let llm: FakeProvider;
  let appDb: Db;
  let app: ReturnType<typeof buildApp>;
  beforeAll(() => {
    appDb = fixtureDb();
    llm = new FakeProvider();
    app = buildApp({
      db: appDb,
      cache: new Cache(appDb, () => FIXED_NOW.getTime()),
      fetchJson: fakeFetchJson().fetchJson,
      snapshot: { now: () => FIXED_NOW },
      llm,
    });
  });
  afterAll(async () => {
    await app.close();
    appDb.close();
  });
  const get = (zip: string) => app.inject({ method: 'GET', url: `/api/snapshot/${zip}/summary` });

  it('400 for an invalid ZIP, 404 for a ZIP without a ZCTA', async () => {
    expect((await get('4810a')).statusCode).toBe(400);
    const res = await get('48106');
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ status: 'no_zcta', zip: '48106' });
    expect(llm.calls).toBe(0);
  });

  it('200 with the AI summary, cached on the second request; the snapshot keeps the template', async () => {
    const res = await get('48104');
    expect(res.statusCode).toBe(200);
    const body = res.json() as { status: string; zip: string; summary: SnapshotFacts['summary']; cached: boolean };
    expect(body).toMatchObject({ status: 'ok', zip: '48104', cached: false, summary: { source: 'ai' } });
    expect(body.summary.paragraphs.length).toBeGreaterThan(0);
    const again = (await get('48104')).json() as { cached: boolean };
    expect(again.cached).toBe(true);
    expect(llm.calls).toBe(1);
    const snap = (await app.inject({ method: 'GET', url: '/api/snapshot/48104' })).json() as SnapshotFacts;
    expect(snap.summary.source).toBe('template');
  });

  it('200 with the template when the AI fails', async () => {
    const failing = fixtureDb();
    const a = buildApp({
      db: failing,
      fetchJson: fakeFetchJson().fetchJson,
      snapshot: { now: () => FIXED_NOW },
      llm: new FakeProvider({ failures: ['error'] }),
    });
    const res = await a.inject({ method: 'GET', url: '/api/snapshot/59317/summary' });
    await a.close();
    failing.close();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ summary: { source: 'template', fallbackReason: 'error: fake provider error' } });
  });
});
