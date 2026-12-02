import { useEffect, useState } from 'react';
import { fetchSnapshot, fetchSummary, type SnapshotLoad } from '../api';
import type { SnapshotSummary } from '../types';
import { isValidZip } from '../format';
import { Link } from './Link';
import { SearchForm } from './SearchForm';
import {
  AccessSection,
  AgeCaveatCallout,
  MeasuresSection,
  RightNowSection,
  SnapshotHeader,
  SourcesSection,
  SummarySection,
} from './Sections';

type PageState = { status: 'loading' } | SnapshotLoad;

export function SnapshotPage({ zip }: { zip: string }) {
  const valid = isValidZip(zip);
  const [state, setState] = useState<PageState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  // The snapshot arrives with the template summary; the AI summary is fetched afterwards and
  // swapped in. On any failure the template simply stays.
  const [aiSummary, setAiSummary] = useState<{ zip: string; summary: SnapshotSummary | null } | null>(null);

  useEffect(() => {
    if (!valid) return;
    const ctrl = new AbortController();
    setState({ status: 'loading' });
    fetchSnapshot(zip.trim(), ctrl.signal)
      .then(setState)
      .catch(() => {
        /* aborted: a newer request replaced this one */
      });
    return () => ctrl.abort();
  }, [zip, valid, attempt]);

  const loadedZip = state.status === 'ok' ? state.facts.zip : null;
  useEffect(() => {
    if (!loadedZip) return;
    const ctrl = new AbortController();
    setAiSummary(null);
    fetchSummary(loadedZip, ctrl.signal)
      .then((summary) => setAiSummary({ zip: loadedZip, summary }))
      .catch(() => {
        /* aborted */
      });
    return () => ctrl.abort();
  }, [loadedZip, attempt]);

  const shown: PageState = valid ? state : { status: 'invalid', message: `“${zip}” is not a 5-digit US ZIP code.` };

  useEffect(() => {
    document.title =
      shown.status === 'ok'
        ? `ZIP ${shown.facts.zip} · Neighborhood Health Snapshot`
        : `ZIP ${zip} · Neighborhood Health Snapshot`;
    if (shown.status !== 'loading') document.getElementById('page-title')?.focus({ preventScroll: true });
  }, [shown.status, zip]);

  if (shown.status === 'loading') {
    return (
      <div className="status-page" role="status" aria-live="polite">
        <div className="spinner" aria-hidden="true" />
        <p>Loading the snapshot for ZIP {zip}…</p>
      </div>
    );
  }

  if (shown.status === 'invalid') {
    return (
      <div className="status-page status-page--left">
        <h1 id="page-title" tabIndex={-1}>
          Check the ZIP code
        </h1>
        <p>Enter a 5-digit US ZIP code to see its snapshot.</p>
        <SearchForm key={zip} initialZip={zip} serverError={shown.message} />
      </div>
    );
  }

  if (shown.status === 'no_zcta') {
    return (
      <div className="status-page status-page--left">
        <p className="eyebrow">ZIP {shown.zip}</p>
        <h1 id="page-title" tabIndex={-1}>
          No neighborhood data for this ZIP code
        </h1>
        <p className="status-page__msg">{shown.message}</p>
        <SearchForm key={zip} />
        <p className="muted">
          Or try an example: <Link href="/zip/48104">48104</Link> · <Link href="/zip/10025">10025</Link> ·{' '}
          <Link href="/zip/59317">59317</Link>
        </p>
      </div>
    );
  }

  if (shown.status === 'error') {
    return (
      <div className="status-page status-page--left">
        <h1 id="page-title" tabIndex={-1}>
          Something went wrong
        </h1>
        <p className="status-page__msg">{shown.message}</p>
        <div className="actions">
          <button type="button" onClick={() => setAttempt((a) => a + 1)}>
            Try again
          </button>
          <Link href="/">Back to search</Link>
        </div>
      </div>
    );
  }

  const f = shown.facts;
  const ai = aiSummary?.zip === f.zip ? aiSummary.summary : null;
  const summaryPending = aiSummary?.zip !== f.zip;
  return (
    <article className="snapshot">
      <SnapshotHeader facts={f} />
      <SummarySection summary={ai ?? f.summary} pending={summaryPending} />
      <AgeCaveatCallout facts={f} />
      <MeasuresSection facts={f} />
      <div className="two-col">
        <AccessSection facts={f} />
        <RightNowSection facts={f} />
      </div>
      <SourcesSection facts={f} />
    </article>
  );
}
