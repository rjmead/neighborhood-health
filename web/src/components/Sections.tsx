import type { ReactNode } from 'react';
import { stateName } from '../../../server/src/summary/states';
import {
  columnYears,
  flagIndicator,
  formatCi,
  formatCount,
  formatDate,
  formatDiff,
  formatPct,
  joinList,
  summaryLabel,
  trendIndicator,
} from '../format';
import type { Illness, MeasureFacts, SnapshotFacts, SnapshotSummary } from '../types';

const ILLNESSES: { id: Illness; label: string }[] = [
  { id: 'flu', label: 'Flu' },
  { id: 'covid', label: 'COVID-19' },
  { id: 'rsv', label: 'RSV' },
];

function Note({ children }: { children: ReactNode }) {
  return <p className="note">{children}</p>;
}

export function SnapshotHeader({ facts }: { facts: SnapshotFacts }) {
  const st = stateName(facts.place.state);
  const pop = facts.population;
  const years = facts.dataYears.zipYears;
  const releases = facts.dataYears.zipReleases;
  return (
    <header className="snap-header">
      <p className="eyebrow">Neighborhood health snapshot</p>
      <h1 id="page-title" tabIndex={-1}>
        ZIP {facts.zip}
      </h1>
      <p className="snap-header__place">
        {facts.place.county}, {st}
      </p>
      <dl className="facts-row">
        {pop.total !== null && (
          <div>
            <dt>Population</dt>
            <dd>
              {formatCount(pop.total)}
              {pop.adults !== null && <span className="muted"> ({formatCount(pop.adults)} adults)</span>}
            </dd>
          </div>
        )}
        <div>
          <dt>Health estimates</dt>
          <dd>
            {years.length ? `${joinList(years.map(String))} survey data` : 'Not available'}
            {releases.length > 0 && <span className="muted"> (CDC PLACES {joinList(releases)} release{releases.length > 1 ? 's' : ''})</span>}
          </dd>
        </div>
      </dl>
      {facts.place.note && <p className="callout callout--info">{facts.place.note}</p>}
    </header>
  );
}

export function SummarySection({ summary: s, pending = false }: { summary: SnapshotSummary; pending?: boolean }) {
  return (
    <section className="card" aria-labelledby="summary-h" aria-busy={pending}>
      <div className="card__head">
        <h2 id="summary-h">Summary</h2>
        <span className="badge" title={s.source === 'ai' ? 'Written by AI from the data below, then checked against it' : 'Built by rules from the data below'}>
          {summaryLabel(s.source)}
        </span>
      </div>
      {pending && (
        <p className="muted summary__pending" role="status">
          Writing the AI summary…
        </p>
      )}
      {s.paragraphs.map((p, i) => (
        <p key={i} className="summary__p">
          {p}
        </p>
      ))}
      {s.highlights.length > 0 && (
        <>
          <h3 className="h-small">Stand-outs</h3>
          <ul className="highlights">
            {s.highlights.map((h, i) => (
              <li key={i}>{h}</li>
            ))}
          </ul>
        </>
      )}
      <p className="disclaimer">
        <strong>Not medical advice.</strong> This page describes area-level estimates for a whole ZIP code, not any
        individual.
      </p>
    </section>
  );
}

function MeasureCells({
  m,
  zipYear,
  stateYear,
  usYear,
  stateFootnote,
  labels,
}: {
  m: MeasureFacts;
  zipYear: string | null;
  stateYear: string | null;
  usYear: string | null;
  stateFootnote: number | null;
  /** Mobile cell labels (the table header is hidden there), including the column's data year. */
  labels: { zip: string; state: string; us: string; compared: string };
}) {
  const ci = m.zip ? formatCi(m.zip.ciLow, m.zip.ciHigh) : null;
  const ind = flagIndicator(m.flag);
  const diff = formatDiff(m.difference);
  return (
    <tr>
      <th scope="row">
        <span className="measure__name">{m.label}</span>
        <span className="measure__group">{m.group}</span>
      </th>
      <td data-label={labels.zip}>
        {m.zip ? (
          <>
            <span className="num">{formatPct(m.zip.value)}</span>
            {ci && <span className="sub">95% CI {ci}</span>}
            {zipYear && <span className="year">{zipYear}</span>}
          </>
        ) : (
          <span className="nodata">No data</span>
        )}
      </td>
      <td data-label={labels.state}>
        {m.state ? (
          <>
            <span className="num">{formatPct(m.state.value)}</span>
            {stateYear && <span className="year">{stateYear}</span>}
          </>
        ) : (
          <span className="nodata">
            —{stateFootnote !== null && <sup>
              <a href={`#measure-note-${stateFootnote}`} aria-label={`Note ${stateFootnote}`}>
                {stateFootnote}
              </a>
            </sup>}
          </span>
        )}
      </td>
      <td data-label={labels.us}>
        {m.us ? (
          <>
            <span className="num">{formatPct(m.us.value)}</span>
            {usYear && <span className="year">{usYear}</span>}
          </>
        ) : (
          <span className="nodata">—</span>
        )}
      </td>
      <td data-label={labels.compared}>
        <span className={`indicator indicator--${m.flag ?? 'none'}`}>
          <span aria-hidden="true" className="indicator__arrow">
            {ind.arrow}
          </span>
          {ind.text}
        </span>
        {diff && m.flag && <span className="sub">{diff}</span>}
        {m.comparedTo === 'us' && <span className="sub basis">vs US average</span>}
      </td>
    </tr>
  );
}

export function MeasuresSection({ facts }: { facts: SnapshotFacts }) {
  const st = stateName(facts.place.state);
  const ms = facts.measures;
  const zipYears = columnYears(ms.map((m) => m.zip?.year ?? null));
  const stateYears = columnYears(ms.map((m) => m.state?.years ?? null));
  const usYears = columnYears(ms.map((m) => m.us?.years ?? null));
  // Show the ZIP column's year label per cell whenever the years are mixed or an older release is used.
  const labelEveryZipCell = facts.dataYears.note !== null;

  const notes: string[] = [];
  const footnoteFor = (m: MeasureFacts): number | null => {
    if (m.state || !m.stateNote) return null;
    let i = notes.indexOf(m.stateNote);
    if (i < 0) i = notes.push(m.stateNote) - 1;
    return i + 1;
  };
  const footnotes = ms.map(footnoteFor);
  const stateLabel = `${st} average`;
  const usBasis = ms.some((m) => m.comparedTo === 'us');
  const withYear = (name: string, y: string | null) => (y ? `${name} (${y})` : name);
  const labels = {
    zip: withYear('This ZIP', zipYears.header),
    state: withYear(stateLabel, stateYears.header),
    us: withYear('US average', usYears.header),
    compared: 'Compared',
  };

  return (
    <section className="card" aria-labelledby="measures-h">
      <div className="card__head">
        <h2 id="measures-h">Health measures</h2>
      </div>
      <p className="lede">
        Share of adults, as modeled by CDC PLACES. “Higher” or “lower” means the ZIP's 95% confidence interval excludes the
        average and the gap is at least {facts.flagRule.thresholdPercentagePoints} percentage points; arrows show direction
        only, not better or worse.
      </p>
      {facts.measuresStatus === 'unavailable' && facts.measuresNote && (
        <p className="callout callout--muted" role="status">
          {facts.measuresNote}
        </p>
      )}
      <div className="table-wrap">
        <table className="measures">
          <caption className="visually-hidden">
            Health measures for ZIP {facts.zip} compared with the {st} and US averages
          </caption>
          <thead>
            <tr>
              <th scope="col">Measure</th>
              <th scope="col">
                This ZIP{zipYears.header && <span className="th-sub">{zipYears.header}</span>}
              </th>
              <th scope="col">
                {stateLabel}
                {stateYears.header && <span className="th-sub">{stateYears.header}</span>}
              </th>
              <th scope="col">
                US average{usYears.header && <span className="th-sub">{usYears.header}</span>}
              </th>
              <th scope="col">
                Compared with {usBasis ? `${st} or US` : st}
              </th>
            </tr>
          </thead>
          <tbody>
            {ms.map((m, i) => (
              <MeasureCells
                key={m.id}
                m={m}
                zipYear={labelEveryZipCell && m.zip?.year ? `${m.zip.year} data` : zipYears.cells[i]!}
                stateYear={stateYears.cells[i]!}
                usYear={usYears.cells[i]!}
                stateFootnote={footnotes[i]!}
                labels={labels}
              />
            ))}
          </tbody>
        </table>
      </div>
      {(notes.length > 0 || (facts.measuresStatus === 'ok' && facts.measuresNote) || facts.dataYears.note) && (
        <div className="table-notes">
          {notes.length > 0 && (
            <ol className="footnotes">
              {notes.map((n, i) => (
                <li key={i} id={`measure-note-${i + 1}`}>
                  {n}
                </li>
              ))}
            </ol>
          )}
          {facts.measuresStatus === 'ok' && facts.measuresNote && <Note>{facts.measuresNote}</Note>}
          {facts.dataYears.note && <Note>{facts.dataYears.note}</Note>}
        </div>
      )}
    </section>
  );
}

export function AgeCaveatCallout({ facts }: { facts: SnapshotFacts }) {
  if (!facts.ageCaveat.on) return null;
  const labels = facts.ageCaveat.lowerMeasures.map(
    (id) => facts.measures.find((m) => m.id === id)?.label.toLowerCase() ?? id,
  );
  return (
    <aside className="callout callout--caveat" aria-labelledby="age-h">
      <h2 id="age-h" className="h-small">
        These results partly reflect a young adult population
      </h2>
      <p>
        In this ZIP, the rates of {joinList(labels)} are all lower than the average. These rates usually rise with age, and PLACES ZIP
        estimates are not age-adjusted, so an area with many young adults (a college town or a military post, for example)
        can look healthier for age reasons alone.
      </p>
    </aside>
  );
}

export function AccessSection({ facts }: { facts: SnapshotFacts }) {
  const p = facts.providers;
  return (
    <section className="card" aria-labelledby="access-h">
      <div className="card__head">
        <h2 id="access-h">Access to care</h2>
        {p.status === 'ok' && <span className="badge">NPI Registry, fetched {formatDate(p.fetchedAt)}</span>}
      </div>
      {p.status !== 'ok' ? (
        <p className="callout callout--muted" role="status">
          Provider counts are unavailable right now. {p.error}
        </p>
      ) : (
        <>
          <p className="lede">
            Registered providers with a practice address in ZIP {facts.zip}. This counts registrations, not capacity.
          </p>
          <ul className="tiles">
            {p.groups.map((g) => (
              <li key={g.id} className="tile">
                <span className="tile__label">{g.label}</span>
                <span className="tile__value">{formatCount(g.total, g.capped)}</span>
                <span className="tile__sub">
                  {formatCount(g.individuals)} individual{g.individuals === 1 ? '' : 's'} ·{' '}
                  {formatCount(g.organizations)} organization{g.organizations === 1 ? '' : 's'}
                </span>
                {g.capped && <span className="tile__sub">At least this many (search limit reached)</span>}
              </li>
            ))}
          </ul>
          <Note>{p.note}</Note>
        </>
      )}
    </section>
  );
}

export function RightNowSection({ facts }: { facts: SnapshotFacts }) {
  const r = facts.respiratory;
  const st = stateName(facts.place.state);
  return (
    <section className="card" aria-labelledby="now-h">
      <div className="card__head">
        <h2 id="now-h">Right now: flu, COVID-19 and RSV</h2>
        {r.status === 'ok' && <span className="badge">Week ending {formatDate(r.weekEnd)}</span>}
      </div>
      {r.status !== 'ok' ? (
        <p className="callout callout--muted" role="status">
          Current respiratory illness activity is unavailable. {r.error}
        </p>
      ) : (
        <>
          <p className="lede">
            CDC activity level and trend, based on emergency department visits.
          </p>
          <ul className="tiles tiles--3">
            {ILLNESSES.map(({ id, label }) => {
              const a = r.illnesses[id];
              const t = trendIndicator(a.trend);
              const us = r.us?.[id];
              return (
                <li key={id} className="tile">
                  <span className="tile__label">{label}</span>
                  <span className="tile__value tile__value--text">{a.level}</span>
                  <span className="tile__trend">
                    <span aria-hidden="true">{t.arrow}</span> {t.text}
                  </span>
                  <span className={a.scope === 'state' ? 'scope scope--state' : 'scope'}>
                    {a.scope === 'state' ? `Showing statewide data (${st})` : r.county}
                  </span>
                  {us && (
                    <span className="tile__sub">
                      US: {us.level}, {trendIndicator(us.trend).text.toLowerCase()}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
          <Note>{r.note}</Note>
        </>
      )}
    </section>
  );
}

export function SourcesSection({ facts }: { facts: SnapshotFacts }) {
  return (
    <section className="card" aria-labelledby="sources-h">
      <h2 id="sources-h">Sources &amp; caveats</h2>
      <ul className="sources">
        {facts.sources.map((s) => (
          <li key={s.name + s.period}>
            <a href={s.url} target="_blank" rel="noreferrer">
              {s.name}
            </a>
            <span className="muted"> · {s.period}</span>
          </li>
        ))}
      </ul>
      <h3 className="h-small">Caveats</h3>
      <ul className="caveats">
        {facts.caveats.map((c) => (
          <li key={c}>{c}</li>
        ))}
        <li>{facts.flagRule.description}</li>
      </ul>
    </section>
  );
}
