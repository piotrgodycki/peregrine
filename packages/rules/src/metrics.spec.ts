import { parseReading, type ReadingV1Input } from '@peregrine/schema';
import { describe, expect, it } from 'vitest';
import { metricsFromReading } from './metrics.js';

function reading(overrides: Partial<ReadingV1Input> = {}) {
  const parsed = parseReading({
    version: 1,
    readingId: '00000000-0000-4000-8000-000000000001',
    collectedAt: '2026-12-19T12:05:00Z',
    agent: { name: 'test', version: '0' },
    host: {
      hostname: 'web-1',
      os: { platform: 'linux' },
      uptimeSeconds: 1,
      cpu: { cores: 4, load: [3, 2, 1] },
      memory: { totalBytes: 8_000, usedBytes: 6_000 },
      disks: [
        { mount: '/', totalBytes: 100, usedBytes: 40 },
        { mount: '/var', totalBytes: 300, usedBytes: 280 },
      ],
    },
    ...overrides,
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed));
  return parsed.reading;
}

const log = (level: 'fatal' | 'error' | 'warn', count: number) => ({
  source: 'app',
  level,
  fingerprint: `${level}-${count}`,
  message: 'boom',
  count,
  firstSeenAt: '2026-12-19T12:00:00Z',
  lastSeenAt: '2026-12-19T12:05:00Z',
});

describe('metricsFromReading', () => {
  it('reads CPU from the load average when the agent sends no usage, memory and each disk', () => {
    expect(metricsFromReading(reading())).toMatchObject({
      cpuPercent: 75,
      memoryPercent: 75,
      disks: [
        { mount: '/', percent: 40 },
        { mount: '/var', percent: 93.3 },
      ],
      queues: [],
    });
  });

  it('prefers the CPU usage the agent measured', () => {
    const r = reading();
    r.host.cpu.usagePercent = 12.5;
    expect(metricsFromReading(r).cpuPercent).toBe(12.5);
  });

  it('spreads error and fatal log lines over the minutes since the previous reading', () => {
    const r = reading({ logs: [log('error', 40), log('fatal', 10), log('warn', 500)] });
    expect(metricsFromReading(r, new Date('2026-12-19T12:00:00Z')).errorRate).toBe(10);
    // Without a previous reading, or one moments ago, the window is one minute.
    expect(metricsFromReading(r).errorRate).toBe(50);
    expect(metricsFromReading(r, new Date('2026-12-19T12:04:50Z')).errorRate).toBe(50);
  });

  it('counts AEM replication queues and overdue WP-Cron events as queues', () => {
    const r = reading({
      platform: {
        aem: {
          role: 'author',
          replicationQueues: [{ agent: 'publish', pending: 120, blocked: true }],
        },
        wordpress: { version: '6.8.3', overdueCronEvents: 4 },
      },
    });
    expect(metricsFromReading(r).queues).toEqual([
      { name: 'publish', size: 120 },
      { name: 'wp-cron', size: 4 },
    ]);
  });
});
