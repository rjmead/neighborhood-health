import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchSummary, isSummary } from './api';
import { summaryLabel } from './format';

const ai = { source: 'ai', paragraphs: ['Some text.'], highlights: ['One'] };

function stubFetch(impl: (url: string) => Promise<Response>) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', (url: string) => {
    calls.push(url);
    return impl(url);
  });
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('fetchSummary (the AI summary swap)', () => {
  it('returns the summary from GET /api/snapshot/:zip/summary', async () => {
    const calls = stubFetch(async () => Response.json({ status: 'ok', zip: '48104', summary: ai, cached: false }));
    expect(await fetchSummary('48104')).toEqual(ai);
    expect(calls).toEqual(['/api/snapshot/48104/summary']);
  });

  it('passes through a server-side template fallback (source "template")', async () => {
    const t = { source: 'template', paragraphs: ['Rules.'], highlights: [], fallbackReason: 'error: timeout' };
    stubFetch(async () => Response.json({ status: 'ok', zip: '48104', summary: t }));
    expect(await fetchSummary('48104')).toEqual(t);
  });

  it('returns null (keep the template) on HTTP errors, bad bodies and network failures', async () => {
    stubFetch(async () => Response.json({ status: 'no_zcta' }, { status: 404 }));
    expect(await fetchSummary('48106')).toBeNull();
    stubFetch(async () => new Response('Bad Gateway', { status: 502 }));
    expect(await fetchSummary('48104')).toBeNull();
    stubFetch(async () => new Response('not json', { status: 200 }));
    expect(await fetchSummary('48104')).toBeNull();
    stubFetch(async () => Response.json({ summary: { source: 'ai', paragraphs: [], highlights: [] } }));
    expect(await fetchSummary('48104')).toBeNull();
    stubFetch(async () => {
      throw new TypeError('network down');
    });
    expect(await fetchSummary('48104')).toBeNull();
  });

  it('rethrows when aborted', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    stubFetch(async () => {
      throw new DOMException('aborted', 'AbortError');
    });
    await expect(fetchSummary('48104', ctrl.signal)).rejects.toThrow();
  });
});

describe('isSummary / summaryLabel', () => {
  it('validates the shape', () => {
    expect(isSummary(ai)).toBe(true);
    expect(isSummary({ ...ai, source: 'other' })).toBe(false);
    expect(isSummary({ ...ai, highlights: [1] })).toBe(false);
    expect(isSummary(null)).toBe(false);
  });

  it('labels the card', () => {
    expect(summaryLabel('ai')).toBe('AI summary');
    expect(summaryLabel('template')).toBe('Automatic summary');
  });
});
