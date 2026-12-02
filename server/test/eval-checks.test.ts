import { describe, expect, it } from 'vitest';
import { mentionsMeasure, runChecks, topFlaggedMeasure } from '../src/eval/checks.js';
import { loadEvalFixture } from '../src/eval/fixture.js';
import { EVAL_ZIPS } from '../src/eval/zips.js';
import { templateSummary } from '../src/summary/template.js';
import { validateSummary } from '../src/summary/validate.js';

describe('eval set', () => {
  it('has 15 captured ZIPs, with 48106 as the only no_zcta case', () => {
    expect(EVAL_ZIPS).toHaveLength(15);
    const statuses = EVAL_ZIPS.map(({ zip }) => [zip, loadEvalFixture(zip).status]);
    expect(statuses.filter(([, s]) => s === 'no_zcta')).toEqual([['48106', 'no_zcta']]);
  });

  it.each(EVAL_ZIPS.filter((z) => z.zip !== '48106').map((z) => z.zip))('the template summary for %s passes the validator and every check', (zip) => {
    const fx = loadEvalFixture(zip);
    if (fx.status !== 'ok') throw new Error('expected facts');
    const t = templateSummary(fx.facts);
    expect(validateSummary(t, fx.facts)).toEqual([]);
    expect(runChecks(t, fx.facts).filter((c) => c.pass === false)).toEqual([]);
  });

  it('covers the branches the prompt has to handle', () => {
    const facts = (zip: string) => {
      const fx = loadEvalFixture(zip);
      if (fx.status !== 'ok') throw new Error('expected facts');
      return fx.facts;
    };
    expect(facts('00601').measuresStatus).toBe('unavailable');
    expect(facts('48104').ageCaveat.on).toBe(true);
    expect(facts('32162').ageCaveat.on).toBe(false); // retirement area
    expect(facts('57104').measures.some((m) => m.stateNote)).toBe(true); // hidden SD average
    const r = facts('19102').respiratory;
    expect(r.status === 'ok' && r.illnesses.flu.scope).toBe('state');
  });
});

describe('eval checks', () => {
  it('picks the flagged measure with the largest |difference|', () => {
    const fx = loadEvalFixture('48104');
    if (fx.status !== 'ok') throw new Error('expected facts');
    expect(topFlaggedMeasure(fx.facts)?.id).toBe('BPHIGH');
  });

  it('matches measure labels and their common names', () => {
    expect(mentionsMeasure('Rates of hypertension were lower.', { id: 'BPHIGH', label: 'High blood pressure' })).toBe(true);
    expect(mentionsMeasure('More adults were uninsured.', { id: 'ACCESS2', label: 'No health insurance (ages 18–64)' })).toBe(true);
    expect(mentionsMeasure('Diabetes was lower.', { id: 'BPHIGH', label: 'High blood pressure' })).toBe(false);
  });

  it('does not count "ages 18–64" as the age caveat, and requires "statewide" for state-scoped values', () => {
    const fx = loadEvalFixture('19102');
    if (fx.status !== 'ok') throw new Error('expected facts');
    const s = { paragraphs: ['No health insurance (ages 18–64) was lower in Pennsylvania. Flu activity was Low.'], highlights: [] };
    const byName = Object.fromEntries(runChecks(s, fx.facts).map((c) => [c.name, c.pass]));
    expect(byName.ageCaveat).toBe(false);
    expect(byName.statewide).toBe(false);
    expect(byName.topMeasure).toBe(false);
  });
});
