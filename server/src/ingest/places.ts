/** A PLACES ZCTA row as returned by Socrata (every value is a string). Only the columns we select. */
export interface PlacesRow {
  locationname?: string;
  measureid?: string;
  datavaluetypeid?: string;
  data_value?: string;
  low_confidence_limit?: string;
  high_confidence_limit?: string;
  year?: string;
  totalpopulation?: string;
  totalpop18plus?: string;
  geolocation?: { type?: string; coordinates?: [number | string, number | string] };
  [key: string]: unknown;
}

export const PLACES_COLUMNS = [
  'locationname',
  'measureid',
  'data_value',
  'low_confidence_limit',
  'high_confidence_limit',
  'year',
  'totalpopulation',
  'totalpop18plus',
  'geolocation',
] as const;

/** Parses a Socrata numeric string. Empty, missing or non-numeric -> null. */
export function toNum(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string' || v.trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** SoQL `$where` for the configured measures, crude prevalence only. */
export function placesWhere(measureIds: readonly string[]): string {
  const list = measureIds.map((m) => `'${m.replace(/'/g, "''")}'`).join(',');
  return `measureid in(${list}) AND datavaluetypeid='CrdPrv'`;
}

/** URL for one page of PLACES rows: filtered server-side, stable order, offset paging. */
export function placesPageUrl(opts: {
  baseUrl: string;
  datasetId: string;
  measureIds: readonly string[];
  limit: number;
  offset: number;
}): string {
  const params = new URLSearchParams({
    $select: PLACES_COLUMNS.join(','),
    $where: placesWhere(opts.measureIds),
    $order: ':id',
    $limit: String(opts.limit),
    $offset: String(opts.offset),
  });
  const base = opts.baseUrl.endsWith('/') ? opts.baseUrl : `${opts.baseUrl}/`;
  return `${base}${opts.datasetId}.json?${params.toString()}`;
}
