import type { FindingRow, InventoryRow } from '@peregrine/db';
import { describe, expect, it } from 'vitest';
import { compareServers, groupFindings } from './components';

const at = new Date('2026-12-20T10:00:00Z');

function component(serverId: string, name: string, version: string): InventoryRow {
  return {
    projectId: 'shop',
    serverId,
    ecosystem: 'npm',
    name,
    version,
    location: '/srv/shop',
    purl: `pkg:npm/${name}@${version}`,
    lastSeenAt: at,
  };
}

function finding(serverId: string, version: string, fixedVersions: string[]): FindingRow {
  return {
    ...component(serverId, 'next', version),
    id: 1,
    advisoryId: 'GHSA-1',
    aliases: ['GHSA-1', 'CVE-2024-1'],
    summary: 'Request forgery',
    severity: 'high',
    cvssScore: 7.5,
    url: 'https://example.com/GHSA-1',
    fixedVersions,
    firstFoundAt: at,
  };
}

describe('compareServers', () => {
  it('puts the versions of a component in one row, vulnerable ones first', () => {
    const rows = compareServers(
      [
        component('web-1', 'next', '14.1.0'),
        component('web-1', 'react', '19.1.2'),
        component('web-2', 'next', '15.5.7'),
        component('web-2', 'react', '19.1.2'),
        component('web-2', 'axios', '1.12.2'),
      ],
      [finding('web-1', '14.1.0', ['14.1.1'])],
    );
    expect(rows).toMatchObject([
      {
        name: 'next',
        versions: { 'web-1': '14.1.0', 'web-2': '15.5.7' },
        differs: true,
        vulnerable: ['web-1'],
      },
      { name: 'axios', versions: { 'web-2': '1.12.2' }, differs: false, vulnerable: [] },
      { name: 'react', differs: false, vulnerable: [] },
    ]);
  });
});

describe('groupFindings', () => {
  it('lists an advisory once with every server it affects', () => {
    expect(
      groupFindings([
        finding('web-1', '14.1.0', ['14.1.1']),
        finding('web-2', '14.0.0', ['14.1.1', '15.0.0']),
      ]),
    ).toMatchObject([
      {
        cve: 'CVE-2024-1',
        fixedVersions: ['14.1.1', '15.0.0'],
        servers: [
          { serverId: 'web-1', version: '14.1.0' },
          { serverId: 'web-2', version: '14.0.0' },
        ],
      },
    ]);
  });
});
