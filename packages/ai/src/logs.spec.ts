import { describe, expect, it } from 'vitest';
import { groupLogs, type LogGroup } from './logs.js';

const log = (fingerprint: string, over: Partial<LogGroup> = {}): LogGroup => ({
  source: 'app',
  level: 'error',
  fingerprint,
  message: `${fingerprint} happened`,
  count: 1,
  firstSeenAt: '2026-12-20T10:00:00Z',
  lastSeenAt: '2026-12-20T10:01:00Z',
  ...over,
});

describe('groupLogs', () => {
  it('adds up the same error across readings and servers', () => {
    const grouped = groupLogs([
      { serverId: 'web-1', logs: [log('db-timeout', { count: 3 })] },
      {
        serverId: 'web-2',
        logs: [
          log('db-timeout', {
            count: 2,
            firstSeenAt: '2026-12-20T09:58:00Z',
            lastSeenAt: '2026-12-20T10:05:00Z',
            message: 'db-timeout after 30s',
          }),
        ],
      },
    ]);

    expect(grouped).toEqual([
      {
        source: 'app',
        level: 'error',
        fingerprint: 'db-timeout',
        message: 'db-timeout after 30s',
        count: 5,
        firstSeenAt: '2026-12-20T09:58:00Z',
        lastSeenAt: '2026-12-20T10:05:00Z',
        servers: ['web-1', 'web-2'],
      },
    ]);
  });

  it('puts the most severe and most frequent first and keeps the limit', () => {
    const grouped = groupLogs(
      [
        {
          serverId: 'web-1',
          logs: [
            log('noisy-warning', { level: 'warn', count: 900 }),
            log('rare-error', { count: 2 }),
            log('crash', { level: 'fatal' }),
            log('common-error', { count: 40 }),
          ],
        },
      ],
      3,
    );

    expect(grouped.map((g) => g.fingerprint)).toEqual(['crash', 'common-error', 'rare-error']);
  });

  it('keeps the same fingerprint from different sources apart', () => {
    const grouped = groupLogs([
      { serverId: 'web-1', logs: [log('timeout', { source: 'nginx' }), log('timeout')] },
    ]);
    expect(grouped).toHaveLength(2);
  });
});
