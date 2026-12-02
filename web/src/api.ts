import type { SnapshotFacts } from './types';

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
  if (res.ok && body && typeof body === 'object' && 'measures' in body) return { status: 'ok', facts: body as SnapshotFacts };
  return { status: 'error', message: `The server returned an error (HTTP ${res.status}). Please try again.` };
}
