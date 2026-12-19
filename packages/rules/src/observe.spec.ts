import { rule as ruleSchema, type Rule } from '@peregrine/schema';
import { describe, expect, it } from 'vitest';
import { advanceConditions, conditionKey } from './hold.js';
import type { Metrics } from './metrics.js';
import { type FindingState, observeProject, type ServerState } from './observe.js';

const rule = (input: Record<string, unknown>): Rule => ruleSchema.parse(input);

const cpu = rule({
  id: 'high-cpu',
  type: 'threshold',
  metric: 'cpu_percent',
  operator: '>',
  value: 85,
  for: '10m',
  severity: 'medium',
});
const disk = rule({
  id: 'disk-almost-full',
  type: 'threshold',
  metric: 'disk_percent',
  operator: '>=',
  value: 90,
  severity: 'high',
});
const heartbeat = rule({
  id: 'agent-silent',
  type: 'heartbeat',
  missingFor: '15m',
  severity: 'high',
});
const worker = rule({
  id: 'checkout-queue-stopped',
  type: 'process',
  process: 'checkout-worker',
  severity: 'critical',
});
const vulnerability = rule({
  id: 'known-vulnerability',
  type: 'vulnerability',
  minSeverity: 'medium',
  severity: 'high',
});

function metrics(at: string, overrides: Partial<Metrics> = {}): Metrics {
  return {
    collectedAt: at,
    cpuPercent: 20,
    memoryPercent: 50,
    disks: [{ mount: '/', percent: 40 }],
    queues: [],
    errorRate: 0,
    ...overrides,
  };
}

function server(overrides: Partial<ServerState> = {}): ServerState {
  return {
    serverId: 'web-1',
    metrics: metrics('2026-12-19T12:00:00Z'),
    processes: [{ name: 'checkout-worker', status: 'running' }],
    silentSince: null,
    ...overrides,
  };
}

function finding(overrides: Partial<FindingState> = {}): FindingState {
  return {
    serverId: 'web-1',
    advisoryId: 'GHSA-35jh-r3h4-6jhm',
    aliases: ['CVE-2021-23337'],
    summary: 'Command Injection in lodash',
    severity: 'high',
    name: 'lodash',
    version: '4.17.20',
    fixedVersions: ['4.17.21'],
    lastConfirmedAt: new Date('2026-12-19T12:00:00Z'),
    ...overrides,
  };
}

describe('observeProject', () => {
  it('sees nothing on a healthy server', () => {
    expect(observeProject([cpu, disk, heartbeat, worker], [server()], []).observations).toEqual([]);
  });

  it('observes a threshold per target, with what was measured', () => {
    const { observations } = observeProject(
      [cpu, disk],
      [
        server({
          metrics: metrics('2026-12-19T12:00:00Z', {
            cpuPercent: 97.5,
            disks: [
              { mount: '/', percent: 40 },
              { mount: '/var', percent: 93.3 },
            ],
          }),
        }),
      ],
      [],
    );
    expect(observations).toMatchObject([
      {
        ruleId: 'high-cpu',
        subject: 'web-1',
        serverId: 'web-1',
        severity: 'medium',
        title: 'CPU at 97.5% (> 85%) on web-1',
        holdSeconds: 600,
      },
      {
        ruleId: 'disk-almost-full',
        subject: 'web-1:/var',
        title: 'Disk /var at 93.3% (>= 90%) on web-1',
        details: { metric: 'disk_percent', target: '/var', value: 93.3, threshold: 90 },
        holdSeconds: 300,
      },
    ]);
  });

  it('observes a process that is not running', () => {
    const { observations } = observeProject(
      [worker],
      [server({ processes: [{ name: 'checkout-worker', status: 'failed' }] })],
      [],
    );
    expect(observations).toMatchObject([
      {
        subject: 'web-1:checkout-worker',
        title: 'checkout-worker is failed on web-1',
        holdSeconds: 120,
      },
    ]);
  });

  it('reports a silent agent and leaves its stale metrics alone', () => {
    const silentSince = new Date('2026-12-19T12:20:00Z');
    const result = observeProject(
      [cpu, heartbeat, worker],
      [
        server({
          silentSince,
          metrics: metrics('2026-12-19T12:00:00Z', { cpuPercent: 99 }),
          processes: [{ name: 'checkout-worker', status: 'failed' }],
        }),
      ],
      [],
    );
    expect(result.observations).toMatchObject([
      {
        ruleId: 'agent-silent',
        title: 'No readings from web-1',
        since: silentSince,
        holdSeconds: 0,
      },
    ]);
    expect(result.silentServers).toEqual(['web-1']);
  });

  it('groups findings of one advisory across servers and skips those below minSeverity', () => {
    const { observations } = observeProject(
      [vulnerability],
      [],
      [
        finding(),
        finding({ serverId: 'web-2', lastConfirmedAt: new Date('2026-12-19T13:00:00Z') }),
        finding({ advisoryId: 'GHSA-low', name: 'zod', severity: 'low' }),
      ],
    );
    expect(observations).toEqual([
      expect.objectContaining({
        ruleId: 'known-vulnerability',
        subject: 'GHSA-35jh-r3h4-6jhm:lodash',
        serverId: null,
        severity: 'high',
        title: 'lodash: CVE-2021-23337 Command Injection in lodash',
        observedAt: new Date('2026-12-19T13:00:00Z'),
        details: expect.objectContaining({
          servers: [
            { serverId: 'web-1', versions: ['4.17.20'] },
            { serverId: 'web-2', versions: ['4.17.20'] },
          ],
          fixedVersions: ['4.17.21'],
        }) as unknown,
      }),
    ]);
  });

  it('counts an advisory without a rating as medium', () => {
    const { observations } = observeProject(
      [vulnerability],
      [],
      [finding({ severity: 'unknown' })],
    );
    expect(observations).toHaveLength(1);
  });
});

describe('advanceConditions', () => {
  const hot = (at: string) =>
    observeProject([cpu], [server({ metrics: metrics(at, { cpuPercent: 97 }) })], []).observations;

  it('fires once the condition held for the rule’s `for` between readings', () => {
    const first = advanceConditions(new Map(), hot('2026-12-19T12:00:00Z'));
    expect(first).toEqual([
      { key: 'high-cpu|web-1', since: new Date('2026-12-19T12:00:00Z'), firing: false },
    ]);
    const since = new Map(first.map((c) => [c.key, c.since]));
    expect(advanceConditions(since, hot('2026-12-19T12:09:00Z'))[0]?.firing).toBe(false);
    expect(advanceConditions(since, hot('2026-12-19T12:10:00Z'))[0]?.firing).toBe(true);
  });

  it('fires at once without a `for`, and from the start the source gives', () => {
    const [silent] = observeProject(
      [heartbeat],
      [server({ silentSince: new Date('2026-12-19T12:20:00Z') })],
      [],
    ).observations;
    if (!silent) throw new Error('expected an observation');
    expect(conditionKey(silent)).toBe('agent-silent|web-1');
    expect(advanceConditions(new Map(), [silent])).toEqual([
      { key: 'agent-silent|web-1', since: new Date('2026-12-19T12:20:00Z'), firing: true },
    ]);
  });
});
