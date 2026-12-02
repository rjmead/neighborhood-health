import type { SnapshotFacts, SnapshotSummary } from './types';

export type SnapshotLoad =
  | { status: 'ok'; facts: SnapshotFacts }
  | { status: 'invalid'; message: string }
  | { status: 'no_zcta'; zip: string; message: string }
  | { status: 'error'; message: string };

/** GET /api/snapshot/:zip, mapped to the page states. Never throws (except on abort). */
export async function fetchSnapshot(zip: string, signal?: AbortSignal): Promise<SnapshotLoad> {
  let res: Response;
  try {
    res = await fetch(`/api/snapshot/${encodeURIComponent(zip)}`, { signal });
  } catch (err) {
    if (signal?.aborted) throw err;
    return { status: 'error', message: 'Could not reach the server. Check your connection and try again.' };
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    // fall through: non-JSON body
  }
  const b = body as { status?: string; message?: string; zip?: string } | null;
  if (res.status === 400 && b?.status === 'invalid') return { status: 'invalid', message: b.message ?? 'Enter a 5-digit US ZIP code.' };
  if (res.status === 404 && b?.status === 'no_zcta') return { status: 'no_zcta', zip: b.zip ?? zip, message: b.message ?? '' };
  // Fresh clone: the server is up but `npm run ingest` hasn't been run. Show its instructions.
  if (res.status === 503 && b?.status === 'not_ingested' && b.message) return { status: 'error', message: b.message };
  if (res.ok && body && typeof body === 'object' && 'measures' in body) return { status: 'ok', facts: body as SnapshotFacts };
  return { status: 'error', message: `The server returned an error (HTTP ${res.status}). Please try again.` };
}

/**
 * GET /api/snapshot/:zip/summary: the AI summary (or the server's template fallback). Returns null
 * on any failure or unexpected body, so the page quietly keeps the template it already shows.
 * Throws only when aborted.
 */
export async function fetchSummary(zip: string, signal?: AbortSignal): Promise<SnapshotSummary | null> {
  let res: Response;
  try {
    res = await fetch(`/api/snapshot/${encodeURIComponent(zip)}/summary`, { signal });
  } catch (err) {
    if (signal?.aborted) throw err;
    return null;
  }
  if (!res.ok) return null;
  try {
    const body = (await res.json()) as { summary?: unknown } | null;
    return isSummary(body?.summary) ? body.summary : null;
  } catch {
    return null;
  }
}

export function isSummary(v: unknown): v is SnapshotSummary {
  if (!v || typeof v !== 'object') return false;
  const s = v as Record<string, unknown>;
  const strings = (a: unknown) => Array.isArray(a) && a.every((x) => typeof x === 'string');
  return (
    (s.source === 'ai' || s.source === 'template') &&
    strings(s.paragraphs) &&
    (s.paragraphs as string[]).length > 0 &&
    strings(s.highlights)
  );
}
