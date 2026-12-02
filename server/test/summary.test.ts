import { describe, expect, it } from 'vitest';
import { loadMeasures, loadSources } from '../src/config.js';
import { buildSnapshot } from '../src/snapshot/build.js';
import type { SnapshotFacts, SummaryInput } from '../src/snapshot/types.js';
import { findBannedPhrases, numbersIn, unknownNumbers, wordCount } from '../src/summary/rules.js';
import { joinList, longDate, templateSummary } from '../src/summary/template.js';
import { FIXED_NOW, FIXTURE_ZIPS, NO_PLACES_ZCTA, fakeFetchJson, fixtureDb } from './helpers/fixture-app.js';

const sources = loadSources();
const measures = loadMeasures();

async function facts(zip: string, opts: { lenient?: boolean; failRespiratory?: boolean } = {}): Promise<SnapshotFacts> {
  const s = opts.lenient ? { ...sources, flags: { ...sources.flags, minStateZctas: 1, minStateCoverage: 0 } } : sources;
  const r = await buildSnapshot(zip, {
    db: fixtureDb(),
    sources: s,
    measures,
    fetchJson: fakeFetchJson({ failRespiratory: opts.failRespiratory }).fetchJson,
    now: () => FIXED_NOW,
  });
  if (r.status !== 'ok') throw new Error(`no snapshot for ${zip}`);
  return r.facts;
}

function input(f: SnapshotFacts): SummaryInput {
  const { summary: _summary, ...rest } = f;
  return structuredClone(rest);
}

const text = (s: { paragraphs: string[]; highlights: string[] }) => [...s.paragraphs, ...s.highlights].join('\n');

function expectRulesPass(f: SummaryInput) {
  const s = templateSummary(f);
  expect(s.source).toBe('template');
  expect(findBannedPhrases(text(s))).toEqual([]);
  expect(unknownNumbers(s, f)).toEqual([]);
  expect(wordCount(s.paragraphs.join(' '))).toBeLessThanOrEqual(120);
  expect(s.highlights.length).toBeLessThanOrEqual(3);
  return s;
}

describe('rules helpers', () => {
  it('finds banned advice, causal and risk phrases', () => {
    expect(findBannedPhrases('You should consult your doctor.')).toEqual(expect.arrayContaining(['you should', 'should', 'consult']));
    expect(findBannedPhrases('Rates are higher because of income, due to poverty.')).toEqual(['because', 'due to']);
    expect(findBannedPhrases('Adults face a higher risk of diabetes.')).toEqual(['risk of']);
    expect(findBannedPhrases('Fewer adults had an annual checkup.')).toEqual([]);
    expect(findBannedPhrases('Shoulder season')).toEqual([]); // word boundaries
  });

  it('extracts numbers and flags ones missing from the facts', async () => {
    expect(numbersIn('20.5% vs 36.40%, week ending 2026-11-21')).toEqual(['20.5', '36.4', '2026', '11', '21']);
    const f = input(await facts('48104'));
    expect(unknownNumbers({ paragraphs: ['Diabetes is 99.9% here.'], highlights: [] }, f)).toEqual(['99.9']);
  });

  it('joins lists and formats dates', () => {
    expect(joinList(['a'])).toBe('a');
    expect(joinList(['a', 'b', 'c'])).toBe('a, b and c');
    expect(joinList(['x and y', 'z'], ', and ')).toBe('x and y, and z');
    expect(longDate('2026-11-21')).toBe('November 21, 2026');
  });
});

describe('templateSummary', () => {
  it.each(FIXTURE_ZIPS.filter((z) => z !== '48106'))('follows the wording rules for %s', async (zip) => {
    expectRulesPass(input(await facts(zip)));
    expectRulesPass(input(await facts(zip, { lenient: true })));
  });

  it('is included in the snapshot response and equals the template output', async () => {
    const f = await facts('48104');
    expect(f.summary).toEqual(templateSummary(input(f)));
  });

  it('names the comparison basis: the US average when the state average is hidden, else the state', async () => {
    const us = templateSummary(input(await facts('48104')));
    expect(text(us)).toContain('the US average');
    expect(text(us)).not.toContain('Michigan average');

    const f = input(await facts('48104'));
    for (const m of f.measures) m.comparedTo = 'state';
    expect(templateSummary(f).paragraphs[0]).toMatch(/^Compared with the Michigan average/);
  });

  it('uses higherMeans for wording (fewer adults had an annual checkup)', async () => {
    const f = input(await facts('48104'));
    for (const m of f.measures) m.flag = 'similar';
    const checkup = f.measures.find((m) => m.id === 'CHECKUP')!;
    const bp = f.measures.find((m) => m.id === 'BPHIGH')!;
    checkup.flag = 'lower';
    bp.flag = 'higher';
    const p = expectRulesPass(f).paragraphs[0]!;
    expect(p).toContain('higher rates of high blood pressure');
    expect(p).toContain('Fewer adults had an annual checkup');
    checkup.flag = 'higher';
    expect(templateSummary(f).paragraphs[0]).toContain('More adults had an annual checkup');
  });

  it('says every measure was similar when nothing is flagged', async () => {
    const f = input(await facts('59317', { lenient: true }));
    const s = expectRulesPass(f);
    expect(s.paragraphs[0]).toMatch(/every health measure was similar to the Montana average/);
    expect(s.highlights).toEqual([]);
  });

  it('mentions the age caveat only when it is on', async () => {
    const f = input(await facts('48104'));
    f.ageCaveat.on = false;
    expect(templateSummary(f).paragraphs[0]).not.toMatch(/young adult/);
    f.ageCaveat.on = true;
    expect(expectRulesPass(f).paragraphs[0]).toMatch(/young adult population; PLACES estimates are not age-adjusted/);
  });

  it('mentions respiratory levels and trends, and highlights High/Very High activity', async () => {
    const f = input(await facts('48104'));
    if (f.respiratory.status !== 'ok') throw new Error('fixture respiratory missing');
    f.respiratory.illnesses.flu = { level: 'Very High', trend: 'Increasing', scope: 'county' };
    f.respiratory.illnesses.covid = { level: 'Low', trend: 'Decreasing', scope: 'state' };
    const s = expectRulesPass(f);
    expect(s.paragraphs[1]).toContain('flu activity was Very High and increasing');
    expect(s.paragraphs[1]).toContain('statewide in Michigan, COVID-19 activity was Low and decreasing');
    expect(s.highlights[0]).toMatch(/^Flu activity: Very High and increasing \(Washtenaw County, week ending/);
  });

  it('handles unavailable measures and respiratory data', async () => {
    const f = input(await facts(NO_PLACES_ZCTA));
    const s = expectRulesPass(f);
    expect(s.paragraphs[0]).toMatch(/no health estimates for ZIP 00601/);
    expect(s.paragraphs[1]).toMatch(/not available/);
    const r = expectRulesPass(input(await facts('48104', { failRespiratory: true })));
    expect(r.paragraphs[1]).toMatch(/not available/);
  });

  it('never uses banned phrases in any branch (all flags higher, then lower, age caveat on)', async () => {
    for (const flag of ['higher', 'lower'] as const) {
      const f = input(await facts('42223'));
      for (const m of f.measures) if (m.zip) m.flag = flag;
      f.ageCaveat.on = true;
      expectRulesPass(f);
    }
  });
});
