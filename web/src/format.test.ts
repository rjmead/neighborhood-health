import { describe, expect, it } from 'vitest';
import {
  columnYears,
  flagIndicator,
  formatCi,
  formatCount,
  formatDate,
  formatDiff,
  formatPct,
  isValidZip,
  joinList,
  trendIndicator,
  yearLabel,
} from './format';
import { matchRoute } from './router';

describe('format helpers', () => {
  it('validates 5-digit ZIPs only', () => {
    expect(isValidZip('48104')).toBe(true);
    expect(isValidZip(' 00601 ')).toBe(true);
    for (const bad of ['', '4810', '481045', '4810a', '48104-1234', 'abcde']) expect(isValidZip(bad)).toBe(false);
  });

  it('formats percentages, CIs and differences', () => {
    expect(formatPct(26)).toBe('26.0%');
    expect(formatPct(5.4)).toBe('5.4%');
    expect(formatPct(null)).toBe('No data');
    expect(formatCi(22.6, 29.5)).toBe('22.6–29.5');
    expect(formatCi(28, null)).toBeNull();
    expect(formatDiff(-6.5)).toBe('−6.5 pts');
    expect(formatDiff(2)).toBe('+2.0 pts');
    expect(formatDiff(0)).toBe('0.0 pts');
    expect(formatDiff(null)).toBeNull();
  });

  it('formats counts with "N+" when capped', () => {
    expect(formatCount(845)).toBe('845');
    expect(formatCount(1200, true)).toBe('1,200+');
    expect(formatCount(0)).toBe('0');
  });

  it('labels data years per column, flagging only the cells that differ', () => {
    expect(yearLabel(2022)).toBe('2022 data');
    expect(yearLabel(null)).toBeNull();
    // 19102 (PA, 2024 release): 2022 everywhere except BPHIGH (2021) and a missing value
    const pa = columnYears([2022, 2022, 2021, 2022, null]);
    expect(pa.header).toBe('2022 data');
    expect(pa.cells).toEqual([null, null, '2021 data', null, null]);
    // US averages: mostly 2022–2023, BPHIGH 2021–2023
    const us = columnYears(['2022–2023', '2021–2023', '2022–2023']);
    expect(us).toEqual({ header: '2022–2023 data', cells: [null, '2021–2023 data', null] });
    expect(columnYears([null, null])).toEqual({ header: null, cells: [null, null] });
  });

  it('gives neutral indicators with text, not just arrows', () => {
    expect(flagIndicator('higher')).toEqual({ arrow: '↑', text: 'Higher' });
    expect(flagIndicator('lower').text).toBe('Lower');
    expect(flagIndicator('similar').text).toBe('Similar');
    expect(flagIndicator(null).text).toBe('Not compared');
    expect(trendIndicator('No Change')).toEqual({ arrow: '→', text: 'No change' });
    expect(trendIndicator('Sparse').text).toMatch(/too little data/i);
    expect(trendIndicator('Data Unavailable').text).toBe('Data Unavailable');
  });

  it('formats dates and lists', () => {
    expect(formatDate('2026-11-21')).toBe('Nov 21, 2026');
    expect(formatDate('bad')).toBe('bad');
    expect(joinList(['a', 'b', 'c'])).toBe('a, b and c');
  });
});

describe('matchRoute', () => {
  it('matches home, ZIP pages and unknown paths', () => {
    expect(matchRoute('/')).toEqual({ name: 'home' });
    expect(matchRoute('/zip/48104')).toEqual({ name: 'zip', zip: '48104' });
    expect(matchRoute('/zip/48104/')).toEqual({ name: 'zip', zip: '48104' });
    expect(matchRoute('/zip/abc')).toEqual({ name: 'zip', zip: 'abc' });
    expect(matchRoute('/nope')).toEqual({ name: 'not_found' });
  });
});
