import { describe, expect, it } from 'vitest';
import {
  countOpen,
  formatTime,
  formatUsd,
  ownersByRole,
  parseId,
  parseStatuses,
  plural,
  shortCommit,
  timeAgo,
  worstSeverity,
} from './format';

describe('timeAgo', () => {
  const now = new Date('2026-12-20T12:00:00Z');
  it.each([
    ['2026-12-20T11:59:30Z', 'just now'],
    ['2026-12-20T11:57:00Z', '3 min ago'],
    ['2026-12-20T07:00:00Z', '5 h ago'],
    ['2026-12-17T12:00:00Z', '3 d ago'],
    ['2026-12-20T12:05:00Z', 'in the future'],
  ])('describes %s as %s', (iso, expected) => {
    expect(timeAgo(new Date(iso), now)).toBe(expected);
  });
});

describe('formatting', () => {
  it('formats times, commits and amounts', () => {
    expect(formatTime(new Date('2026-12-20T10:05:42Z'))).toBe('2026-12-20 10:05 UTC');
    expect(formatTime(null)).toBe('—');
    expect(shortCommit('0123456789abcdef')).toBe('0123456');
    expect(shortCommit(null)).toBe('no commit');
    expect(formatUsd(0.158)).toBe('$0.16');
  });

  it('sums up open incidents', () => {
    expect(worstSeverity({ medium: 1, high: 2, critical: 0 })).toBe('high');
    expect(worstSeverity({})).toBeUndefined();
    expect(countOpen({ medium: 1, high: 2 })).toBe(3);
    expect(plural(1, 'server')).toBe('1 server');
    expect(plural(2, 'agent has', 'agents have')).toBe('2 agents have');
  });

  it('groups owners by role', () => {
    expect(
      ownersByRole([
        { role: 'frontend', name: 'Anna Nowak' },
        { role: 'devops', name: 'Tomasz Kowalski' },
        { role: 'frontend', name: 'Ola' },
      ]),
    ).toEqual([
      ['devops', ['Tomasz Kowalski']],
      ['frontend', ['Anna Nowak', 'Ola']],
    ]);
  });
});

describe('search parameters', () => {
  it('reads incident statuses and falls back to unresolved ones', () => {
    expect(parseStatuses(undefined)).toEqual(['open', 'acknowledged']);
    expect(parseStatuses('resolved')).toEqual(['resolved']);
    expect(parseStatuses(['open', 'bogus'])).toEqual(['open']);
    expect(parseStatuses('all')).toEqual(['open', 'acknowledged', 'resolved']);
    expect(parseStatuses('bogus')).toEqual(['open', 'acknowledged']);
  });

  it('accepts only positive integer ids', () => {
    expect(parseId('42')).toBe(42);
    for (const bad of ['0', '-1', '1.5', 'abc', '99999999999', '01']) {
      expect(parseId(bad)).toBeUndefined();
    }
  });
});
