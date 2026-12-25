import { describe, expect, it } from 'vitest';
import {
  affectedPackage,
  describeIncidentEvent,
  describeServerEvent,
  incidentFacts,
  measuredLoad,
} from './describe';

const disk = {
  metric: 'disk_percent',
  target: '/var',
  value: 93.3,
  operator: '>=',
  threshold: 90,
};

describe('incident details', () => {
  it('says what a rule measured', () => {
    expect(incidentFacts('threshold', disk)).toEqual([
      ['Disk /var', '93.3%'],
      ['Alerts when', '>= 90%'],
    ]);
    expect(incidentFacts('process', { process: 'worker', status: 'failed' })).toEqual([
      ['Process', 'worker'],
      ['State', 'failed'],
    ]);
    expect(
      incidentFacts(
        'heartbeat',
        { silentSince: '2026-12-20T10:00:00Z' },
        new Date('2026-12-20T10:20:00Z'),
      ),
    ).toEqual([['Last heard from', '20 min ago']]);
  });

  it('shows nothing for details it does not know', () => {
    expect(incidentFacts('cost', { usd: 3 })).toEqual([]);
    expect(incidentFacts('heartbeat', null)).toEqual([]);
    expect(affectedPackage('vulnerability', {})).toBeUndefined();
    expect(measuredLoad('threshold', { metric: 'queue_size', threshold: 5 })).toBeUndefined();
  });

  it('finds the load chart and the affected package', () => {
    expect(measuredLoad('threshold', disk)).toEqual({ metric: 'diskPercent', threshold: 90 });
    expect(
      affectedPackage('vulnerability', {
        package: 'next',
        advisoryId: 'GHSA-1',
        aliases: ['CVE-2024-1'],
        advisorySeverity: 'high',
        fixedVersions: ['14.1.1'],
        servers: [{ serverId: 'web-1', versions: ['14.1.0'] }],
      }),
    ).toEqual({
      name: 'next',
      advisoryId: 'GHSA-1',
      cve: 'CVE-2024-1',
      advisorySeverity: 'high',
      fixedVersions: ['14.1.1'],
      servers: [{ serverId: 'web-1', versions: ['14.1.0'] }],
    });
  });
});

describe('events', () => {
  it('tells the steps of an incident', () => {
    expect(describeIncidentEvent('acknowledged', { note: 'on it' }, 'Anna Nowak')).toEqual({
      title: 'Acknowledged by Anna Nowak',
      note: 'on it',
    });
    expect(describeIncidentEvent('resolved', { resolution: 'cleared' }).title).toBe(
      'Cleared on its own',
    );
    expect(describeIncidentEvent('jira_issue_created', { issueKey: 'SHOP-1' }).title).toBe(
      'Jira issue SHOP-1 created',
    );
    expect(describeIncidentEvent('something_new', null).title).toBe('Something new');
  });

  it('tells what changed on a server', () => {
    expect(
      describeServerEvent('component.version_changed', {
        name: 'next',
        from: '15.1.0',
        to: '15.5.7',
        direction: 'upgrade',
      }),
    ).toEqual({ title: 'Upgraded', about: 'next 15.1.0 to 15.5.7', tone: 'plain' });
    expect(describeServerEvent('process.stopped', { process: 'web', status: 'failed' })).toEqual({
      title: 'Process stopped',
      about: 'web, now failed',
      tone: 'bad',
    });
    expect(describeServerEvent('disk.replaced', {}).title).toBe('Disk replaced');
  });
});
