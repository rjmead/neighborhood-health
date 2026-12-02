/** Small pure formatting helpers for the snapshot page (unit-tested in format.test.ts). */

/** A valid ZIP is exactly 5 digits (the server rejects ZIP+4 too). */
export function isValidZip(raw: string): boolean {
  return /^\d{5}$/.test(raw.trim());
}

/** 26 → "26.0%"; null → "No data". PLACES publishes 1 decimal. */
export function formatPct(value: number | null | undefined): string {
  return value === null || value === undefined ? 'No data' : `${value.toFixed(1)}%`;
}

/** Confidence interval "22.6–29.5", or null when either bound is missing. */
export function formatCi(low: number | null, high: number | null): string | null {
  return low === null || high === null ? null : `${low.toFixed(1)}–${high.toFixed(1)}`;
}

/** 1200 → "1,200"; capped → "1,200+" (the NPI search hit its cap, so this is a lower bound). */
export function formatCount(n: number, capped = false): string {
  return `${n.toLocaleString('en-US')}${capped ? '+' : ''}`;
}

/** -6.5 → "−6.5 pts"; 2 → "+2.0 pts"; 0 → "0.0 pts". */
export function formatDiff(d: number | null): string | null {
  if (d === null) return null;
  const sign = d > 0 ? '+' : d < 0 ? '−' : '';
  return `${sign}${Math.abs(d).toFixed(1)} pts`;
}

/** "2023" → "2023 data"; "2022–2023" → "2022–2023 data". */
export function yearLabel(years: string | number | null | undefined): string | null {
  return years === null || years === undefined || years === '' ? null : `${years} data`;
}

/**
 * Data-year labels for one table column: the most common year goes in the column header,
 * and only cells that differ from it get their own label (e.g. BPHIGH "2021 data").
 */
export function columnYears(years: (string | number | null)[]): { header: string | null; cells: (string | null)[] } {
  const counts = new Map<string, number>();
  for (const y of years) if (y !== null && y !== '') counts.set(String(y), (counts.get(String(y)) ?? 0) + 1);
  let header: string | null = null;
  let best = 0;
  for (const [y, n] of counts) if (n > best || (n === best && header !== null && y > header)) [header, best] = [y, n];
  return {
    header: yearLabel(header),
    cells: years.map((y) => (y === null || y === '' || String(y) === header ? null : yearLabel(y))),
  };
}

export type Direction = 'higher' | 'lower' | 'similar';

/** Neutral indicator: an arrow (decorative) plus words. No good/bad color. */
export function flagIndicator(flag: Direction | null): { arrow: string; text: string } {
  switch (flag) {
    case 'higher':
      return { arrow: '↑', text: 'Higher' };
    case 'lower':
      return { arrow: '↓', text: 'Lower' };
    case 'similar':
      return { arrow: '≈', text: 'Similar' };
    default:
      return { arrow: '–', text: 'Not compared' };
  }
}

/** CDC trend label → arrow + lower-case words. */
export function trendIndicator(trend: string): { arrow: string; text: string } {
  switch (trend) {
    case 'Increasing':
      return { arrow: '↑', text: 'Increasing' };
    case 'Decreasing':
      return { arrow: '↓', text: 'Decreasing' };
    case 'No Change':
      return { arrow: '→', text: 'No change' };
    case 'Sparse':
      return { arrow: '·', text: 'Too little data for a trend' };
    default:
      return { arrow: '·', text: trend || 'Data unavailable' };
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-11-21" → "Nov 21, 2026" (no Date/timezone involved). */
export function formatDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}` : iso;
}

/** ["a","b","c"] → "a, b and c". */
export function joinList(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** Badge text for the summary card: "AI summary" or "Automatic summary" (the rule-based template). */
export function summaryLabel(source: 'ai' | 'template'): string {
  return source === 'ai' ? 'AI summary' : 'Automatic summary';
}
