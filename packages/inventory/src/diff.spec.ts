import { parseReading, type Reading, type ReadingV1Input } from '@peregrine/schema';
import { describe, expect, it } from 'vitest';
import { diffSnapshots, snapshotFromReading } from './diff.js';

function reading(changes: Partial<ReadingV1Input> = {}): Reading {
  const result = parseReading({
    version: 1,
    readingId: '6f1c1f0e-8d0b-4c64-9a4e-6d1e7f0c2a11',
    collectedAt: '2026-12-19T10:00:00Z',
    agent: { name: 'test', version: '0' },
    host: {
      hostname: 'shop-web-1.example.com',
      os: { platform: 'linux', name: 'Ubuntu 24.04.1 LTS' },
      uptimeSeconds: 1,
      cpu: { cores: 1, load: [0, 0, 0] },
      memory: { totalBytes: 1, usedBytes: 1 },
    },
    runtimes: [{ name: 'node', version: '22.20.0' }],
    components: [
      { ecosystem: 'npm', name: 'next', version: '15.1.0', location: '/srv/shop', direct: true },
      { ecosystem: 'npm', name: 'lodash', version: '4.17.21', location: '/srv/shop' },
    ],
    processes: [
      { name: 'shop-web', status: 'running', restarts: 2 },
      { name: 'nginx', status: 'running' },
    ],
    ...changes,
  });
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result.reading;
}

describe('snapshotFromReading', () => {
  it('lists components and runtimes with PURLs, keyed by ecosystem, name and location', () => {
    const snapshot = snapshotFromReading(reading());

    expect(snapshot.components).toEqual([
      {
        key: 'npm|lodash|/srv/shop',
        ecosystem: 'npm',
        name: 'lodash',
        version: '4.17.21',
        location: '/srv/shop',
        purl: 'pkg:npm/lodash@4.17.21',
        direct: null,
        active: null,
      },
      {
        key: 'npm|next|/srv/shop',
        ecosystem: 'npm',
        name: 'next',
        version: '15.1.0',
        location: '/srv/shop',
        purl: 'pkg:npm/next@15.1.0',
        direct: true,
        active: null,
      },
      {
        key: 'runtime|node|',
        ecosystem: 'runtime',
        name: 'node',
        version: '22.20.0',
        location: '',
        purl: 'pkg:generic/node@22.20.0',
        direct: null,
        active: null,
      },
    ]);
  });

  it('keeps the last entry when a reading lists a component twice', () => {
    const snapshot = snapshotFromReading(
      reading({
        components: [
          { ecosystem: 'npm', name: 'next', version: '15.0.0' },
          { ecosystem: 'npm', name: 'next', version: '15.1.0' },
        ],
      }),
    );

    expect(snapshot.components.filter((c) => c.name === 'next').map((c) => c.version)).toEqual([
      '15.1.0',
    ]);
  });
});

describe('diffSnapshots', () => {
  it('reports only the first reading of a server, not every component', () => {
    expect(diffSnapshots(undefined, snapshotFromReading(reading()))).toEqual([
      { type: 'agent.first_reading', details: { components: 3, processes: 2 } },
    ]);
  });

  it('reports nothing when nothing changed', () => {
    const snapshot = snapshotFromReading(reading());

    expect(diffSnapshots(snapshot, snapshotFromReading(reading()))).toEqual([]);
  });

  it('reports added, removed and changed components with the direction of a change', () => {
    const before = snapshotFromReading(reading());
    const after = snapshotFromReading(
      reading({
        runtimes: [{ name: 'node', version: '20.19.0' }],
        components: [
          { ecosystem: 'npm', name: 'next', version: '15.5.7', location: '/srv/shop' },
          { ecosystem: 'npm', name: 'zod', version: '4.1.12', location: '/srv/shop' },
        ],
      }),
    );

    expect(diffSnapshots(before, after)).toEqual([
      {
        type: 'component.removed',
        details: {
          ecosystem: 'npm',
          name: 'lodash',
          version: '4.17.21',
          location: '/srv/shop',
          purl: 'pkg:npm/lodash@4.17.21',
        },
      },
      {
        type: 'component.version_changed',
        details: {
          ecosystem: 'npm',
          name: 'next',
          location: '/srv/shop',
          from: '15.1.0',
          to: '15.5.7',
          direction: 'upgrade',
          purl: 'pkg:npm/next@15.5.7',
        },
      },
      {
        type: 'component.added',
        details: {
          ecosystem: 'npm',
          name: 'zod',
          version: '4.1.12',
          location: '/srv/shop',
          purl: 'pkg:npm/zod@4.1.12',
        },
      },
      {
        type: 'component.version_changed',
        details: {
          ecosystem: 'runtime',
          name: 'node',
          location: '',
          from: '22.20.0',
          to: '20.19.0',
          direction: 'downgrade',
          purl: 'pkg:generic/node@20.19.0',
        },
      },
    ]);
  });

  it('reports processes that stopped, recovered, disappeared or restarted', () => {
    const before = snapshotFromReading(
      reading({
        processes: [
          { name: 'shop-web', status: 'running', restarts: 2 },
          { name: 'nginx', status: 'running' },
          { name: 'worker', status: 'failed' },
          { name: 'cron', status: 'running' },
        ],
      }),
    );
    const after = snapshotFromReading(
      reading({
        processes: [
          { name: 'shop-web', status: 'running', restarts: 5 },
          { name: 'nginx', status: 'stopped' },
          { name: 'worker', status: 'running' },
        ],
      }),
    );

    expect(diffSnapshots(before, after)).toEqual([
      { type: 'process.missing', details: { process: 'cron', previousStatus: 'running' } },
      {
        type: 'process.stopped',
        details: { process: 'nginx', status: 'stopped', previousStatus: 'running' },
      },
      { type: 'process.restarted', details: { process: 'shop-web', restarts: { from: 2, to: 5 } } },
      { type: 'process.recovered', details: { process: 'worker', previousStatus: 'failed' } },
    ]);
  });
});
