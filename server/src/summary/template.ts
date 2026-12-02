import type { Activity, Illness, MeasureFacts, SnapshotSummary, SummaryInput } from '../snapshot/types.js';
import { stateName } from './states.js';

/**
 * Rule-based summary built only from the facts JSON. It is the summary shown in Phase 4 and the
 * fallback for the AI summary in Phase 5. Rules (see src/summary/rules.ts): only numbers from the
 * facts, no advice, no causal claims, no "risk of"; mention the comparison basis, the age caveat
 * and notable respiratory activity; at most ~120 words plus up to 3 highlights.
 */

/** Noun phrases for "higher/lower rates of …" (measures where higher means worse). */
const RATE_NOUNS: Record<string, string> = {
  DIABETES: 'diabetes',
  OBESITY: 'obesity',
  BPHIGH: 'high blood pressure',
  DEPRESSION: 'depression',
  MHLTH: 'frequent mental distress',
  CSMOKING: 'smoking',
  LPA: 'physical inactivity',
  ACCESS2: 'uninsurance',
  FOODINSECU: 'food insecurity',
};

/** Verb phrases for "more/fewer adults …" (measures where higher means better). */
const BETTER_VERBS: Record<string, string> = {
  CHECKUP: 'had an annual checkup',
};

const ILLNESS_NAMES: Record<Illness, string> = { flu: 'flu', covid: 'COVID-19', rsv: 'RSV' };
const ILLNESS_ORDER: Illness[] = ['flu', 'covid', 'rsv'];
const HIGH_LEVELS = new Set(['High', 'Very High']);
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/**
 * ["a"] → "a"; ["a","b"] → "a and b"; ["a","b","c"] → "a, b and c".
 * Use lastSep ", and " when the items themselves contain "and".
 */
export function joinList(items: string[], lastSep = ' and '): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')}${lastSep}${items[items.length - 1]}`;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** "2026-11-21" → "November 21, 2026" (same digits, so the number check still matches). */
export function longDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  return `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}`;
}

function basisName(basis: 'state' | 'us', state: string): string {
  return basis === 'us' ? 'the US average' : `the ${stateName(state)} average`;
}

function rateNoun(m: MeasureFacts): string {
  return RATE_NOUNS[m.id] ?? m.label.toLowerCase();
}

function betterVerb(m: MeasureFacts): string {
  return BETTER_VERBS[m.id] ?? `reported ${m.label.toLowerCase()}`;
}

/** One sentence for the measures flagged against one comparison basis, or null if none are. */
function comparisonSentence(measures: MeasureFacts[], basis: 'state' | 'us', facts: SummaryInput): string | null {
  const flagged = measures.filter((m) => m.comparedTo === basis && (m.flag === 'higher' || m.flag === 'lower'));
  if (!flagged.length) return null;
  const worse = flagged.filter((m) => m.higherMeans === 'worse');
  const better = flagged.filter((m) => m.higherMeans === 'better');
  const higher = worse.filter((m) => m.flag === 'higher').map(rateNoun);
  const lower = worse.filter((m) => m.flag === 'lower').map(rateNoun);
  const rateParts = [
    ...(lower.length ? [`lower rates of ${joinList(lower)}`] : []),
    ...(higher.length ? [`higher rates of ${joinList(higher)}`] : []),
  ];
  const more = better.filter((m) => m.flag === 'higher').map(betterVerb);
  const fewer = better.filter((m) => m.flag === 'lower').map(betterVerb);
  const betterParts = [
    ...(more.length ? [`more adults ${joinList(more)}`] : []),
    ...(fewer.length ? [`fewer adults ${joinList(fewer)}`] : []),
  ];
  const lead = `Compared with ${basisName(basis, facts.place.state)}`;
  if (rateParts.length) {
    const s = `${lead}, adults in ZIP ${facts.zip} had ${joinList(rateParts, ', and ')}.`;
    return betterParts.length ? `${s} ${capitalize(joinList(betterParts))}.` : s;
  }
  return `${lead}, ${joinList(betterParts)} in ZIP ${facts.zip}.`;
}

function measuresParagraph(facts: SummaryInput): string {
  const place = stateName(facts.place.state);
  if (facts.measuresStatus === 'unavailable') {
    return `CDC PLACES has no health estimates for ZIP ${facts.zip}, so its health measures can't be compared with the ${place} or US average.`;
  }
  const withValues = facts.measures.filter((m) => m.zip && m.flag);
  const sentences = (['state', 'us'] as const)
    .map((b) => comparisonSentence(facts.measures, b, facts))
    .filter((s): s is string => s !== null);
  const similar = withValues.filter((m) => m.flag === 'similar');
  if (!sentences.length) {
    const basis = withValues.some((m) => m.comparedTo === 'state') ? 'state' : 'us';
    sentences.push(
      `In ZIP ${facts.zip}, every health measure was similar to ${basisName(basis, facts.place.state)}: ` +
        `no measure was ${facts.flagRule.thresholdPercentagePoints} or more percentage points apart with a confidence interval that excludes the average.`,
    );
  } else if (similar.length) {
    sentences.push(similar.length === 1 ? `${capitalize(rateNounOrLabel(similar[0]!))} was similar.` : 'The other measures were similar.');
  }
  if (facts.ageCaveat.on) {
    sentences.push('Some of these differences may partly reflect a young adult population; PLACES estimates are not age-adjusted.');
  }
  if (facts.dataYears.zipYears.length) {
    sentences.push(`These are modeled estimates from ${joinList(facts.dataYears.zipYears.map(String))} survey data.`);
  }
  return sentences.join(' ');
}

function rateNounOrLabel(m: MeasureFacts): string {
  return m.higherMeans === 'worse' ? rateNoun(m) : m.label.toLowerCase();
}

function activityPhrase(a: Activity): string {
  if (a.level === 'Data Unavailable') return 'unavailable';
  const trend: Record<string, string> = {
    Increasing: ' and increasing',
    Decreasing: ' and decreasing',
    'No Change': ' and steady',
    Sparse: ' (too little data for a trend)',
  };
  return `${a.level}${trend[a.trend] ?? ''}`;
}

function respiratoryParagraph(facts: SummaryInput): string {
  const r = facts.respiratory;
  if (r.status !== 'ok') return 'Current flu, COVID-19 and RSV activity is not available for this area.';
  const scopeParts: string[] = [];
  for (const scope of ['county', 'state'] as const) {
    const ills = ILLNESS_ORDER.filter((i) => r.illnesses[i].scope === scope);
    if (!ills.length) continue;
    // Group illnesses that share the same level and trend: "flu and RSV activity was Low and increasing".
    const groups = new Map<string, Illness[]>();
    for (const i of ills) {
      const key = activityPhrase(r.illnesses[i]);
      groups.set(key, [...(groups.get(key) ?? []), i]);
    }
    const clauses = [...groups].map(([phrase, is]) => `${joinList(is.map((i) => ILLNESS_NAMES[i]))} activity was ${phrase}`);
    const where = scope === 'county' ? `in ${r.county}` : `statewide in ${stateName(facts.place.state)}`;
    scopeParts.push(`${where}, ${joinList(clauses, ', and ')}`);
  }
  return `For the week ending ${longDate(r.weekEnd)}, CDC emergency department data showed: ${scopeParts.join('; ')}.`;
}

function highlights(facts: SummaryInput): string[] {
  const out: string[] = [];
  const r = facts.respiratory;
  if (r.status === 'ok') {
    for (const i of ILLNESS_ORDER) {
      const a = r.illnesses[i];
      if (HIGH_LEVELS.has(a.level)) {
        const where = a.scope === 'county' ? r.county : `${stateName(facts.place.state)} statewide`;
        out.push(`${capitalize(ILLNESS_NAMES[i])} activity: ${activityPhrase(a)} (${where}, week ending ${longDate(r.weekEnd)})`);
      }
    }
  }
  const flagged = facts.measures
    .filter((m) => (m.flag === 'higher' || m.flag === 'lower') && m.zip && m.difference !== null)
    .sort((a, b) => Math.abs(b.difference!) - Math.abs(a.difference!));
  for (const m of flagged) {
    const avg = m.comparedTo === 'us' ? m.us : m.state;
    if (!avg || !m.zip || !m.comparedTo) continue;
    const name = m.comparedTo === 'us' ? 'US average' : `${stateName(facts.place.state)} average`;
    out.push(`${m.label}: ${m.zip.value}% vs ${avg.value}% ${name}`);
  }
  return out.slice(0, 3);
}

/** Builds the template summary. Pure: same facts in, same text out. */
export function templateSummary(facts: SummaryInput): SnapshotSummary {
  return {
    source: 'template',
    paragraphs: [measuresParagraph(facts), respiratoryParagraph(facts)],
    highlights: highlights(facts),
  };
}
