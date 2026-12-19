import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { loadConfig } from '@peregrine/config';
import {
  applySync,
  createAgentToken,
  MIGRATIONS_FOLDER,
  schema,
  storeReading,
  verifyAgentToken,
} from '@peregrine/db';
import { parseReading, type ReadingV1Input } from '@peregrine/schema';
import {
  type Advisory,
  type OsvClient,
  type PackageQuery,
  parseAdvisory,
} from '@peregrine/vulnerabilities';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { describeEvent } from './inventory.js';
import {
  type ScanDependencies,
  vulnerabilitiesListCommand,
  vulnerabilitiesScanCommand,
} from './vulnerabilities.js';

const EXAMPLE = new URL('../../../../examples/config', import.meta.url).pathname;
const FIXTURES = new URL('../../../vulnerabilities/src/fixtures/', import.meta.url);
const NOW = new Date('2026-12-19T12:00:00Z');
const opts = { databaseUrl: 'postgres://test' };

function fixture(id: string): Advisory {
  return parseAdvisory(JSON.parse(readFileSync(new URL(`${id}.json`, FIXTURES), 'utf8')));
}

class FakeOsv implements OsvClient {
  readonly advisories = new Map([
    ['GHSA-fr5h-rqp8-mj6g', fixture('GHSA-fr5h-rqp8-mj6g')],
    ['GHSA-35jh-r3h4-6jhm', fixture('GHSA-35jh-r3h4-6jhm')],
  ]);
  readonly affected = new Map([
    ['next|14.1.0', 'GHSA-fr5h-rqp8-mj6g'],
    ['lodash|4.17.20', 'GHSA-35jh-r3h4-6jhm'],
  ]);

  queryBatch(queries: PackageQuery[]) {
    return Promise.resolve(
      queries.map((q) => {
        const id = this.affected.get(`${q.name}|${q.version}`);
        const advisory = id ? this.advisories.get(id) : undefined;
        return id && advisory ? [{ id, modified: advisory.modified }] : [];
      }),
    );
  }

  getAdvisory(id: string) {
    const found = this.advisories.get(id);
    return found ? Promise.resolve(found) : Promise.reject(new Error(`no ${id}`));
  }
}

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let deps: ScanDependencies;
let osvUrl: string | undefined;
let sequence = 0;

beforeEach(async () => {
  client = new PGlite();
  db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  const { config } = await loadConfig(EXAMPLE);
  if (!config) throw new Error('example config should load');
  await applySync(db, config);
  osvUrl = undefined;
  const osv = new FakeOsv();
  deps = {
    openDatabase: () => ({ db, close: () => Promise.resolve() }),
    now: () => NOW,
    osv: (url) => {
      osvUrl = url;
      return osv;
    },
  };

  await report('shop-frontend', 'web-1', [
    { ecosystem: 'npm', name: 'next', version: '14.1.0', location: '/srv/shop' },
    { ecosystem: 'npm', name: 'lodash', version: '4.17.20', location: '/srv/shop' },
  ]);
  await report('shop-frontend', 'web-2', [
    { ecosystem: 'npm', name: 'lodash', version: '4.17.21', location: '/srv/shop' },
  ]);
});

afterEach(async () => {
  await client.close();
});

async function report(
  projectId: string,
  serverId: string,
  components: ReadingV1Input['components'],
) {
  sequence++;
  const { token } = await createAgentToken(db, projectId, serverId);
  const verified = await verifyAgentToken(db, token);
  if (!verified.ok) throw new Error('token rejected');
  const result = parseReading({
    version: 1,
    readingId: `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`,
    collectedAt: '2026-12-19T11:00:00Z',
    agent: { name: 'peregrine-agent', version: '0.1.0' },
    host: {
      hostname: 'x',
      os: { platform: 'linux' },
      uptimeSeconds: 1,
      cpu: { cores: 1, load: [0, 0, 0] },
      memory: { totalBytes: 1, usedBytes: 1 },
    },
    components,
  });
  if (!result.ok) throw new Error(JSON.stringify(result));
  await storeReading(db, verified.agent, result.reading, NOW);
}

describe('peregrine vulnerabilities scan', () => {
  it('checks the inventory against OSV and reports what it found', async () => {
    const { ok, output } = await vulnerabilitiesScanCommand(opts, {}, deps);

    expect(ok).toBe(true);
    expect(osvUrl).toBe('https://api.osv.dev/');
    expect(output).toBe(
      [
        '✓ Checked 3 package versions (0 from the cache, 2 advisories fetched).',
        '  2 new findings, 0 resolved.',
      ].join('\n'),
    );
  });

  it('uses --osv-url before $OSV_API_URL', async () => {
    await vulnerabilitiesScanCommand(opts, { OSV_API_URL: 'http://env/' }, deps);
    expect(osvUrl).toBe('http://env/');
    await vulnerabilitiesScanCommand(
      { ...opts, osvUrl: 'http://flag/' },
      { OSV_API_URL: 'http://env/' },
      deps,
    );
    expect(osvUrl).toBe('http://flag/');
  });

  it('rejects a cache TTL that is not a duration', async () => {
    const { ok, output } = await vulnerabilitiesScanCommand(
      { ...opts, cacheTtl: '12 hours' },
      {},
      deps,
    );
    expect(ok).toBe(false);
    expect(output).toBe('✗ --cache-ttl must be a duration like 30m or 12h.');
  });
});

describe('peregrine vulnerabilities list', () => {
  beforeEach(async () => {
    await vulnerabilitiesScanCommand(opts, {}, deps);
  });

  it('lists open findings, most severe first, with the CVE and the fixed version', async () => {
    const { ok, output } = await vulnerabilitiesListCommand(undefined, opts, {}, deps);

    expect(ok).toBe(true);
    const lines = output.split('\n');
    expect(lines[0]).toMatch(/^SEVERITY +SERVER +PACKAGE +FIXED IN +ADVISORY +SUMMARY$/);
    expect(lines[1]).toMatch(
      /^high 7\.5 +shop-frontend\/web-1 +next@14\.1\.0 +14\.1\.1 +GHSA-fr5h-rqp8-mj6g \(CVE-2024-34351\) +/,
    );
    expect(lines[2]).toMatch(
      /^high 7\.2 +shop-frontend\/web-1 +lodash@4\.17\.20 +4\.17\.21 +GHSA-35jh-r3h4-6jhm \(CVE-2021-23337\) +/,
    );
    expect(lines.at(-1)).toBe('2 open findings on 1 server.');
  });

  it('filters by minimum severity', async () => {
    const { output } = await vulnerabilitiesListCommand(
      'shop-frontend',
      { ...opts, severity: 'critical' },
      {},
      deps,
    );
    expect(output).toBe('No open vulnerabilities.');
  });

  it('rejects an unknown severity', async () => {
    const { ok, output } = await vulnerabilitiesListCommand(
      undefined,
      { ...opts, severity: 'moderate' },
      {},
      deps,
    );
    expect(ok).toBe(false);
    expect(output).toBe('✗ --severity must be one of critical, high, medium, low.');
  });

  it('prints JSON with --json', async () => {
    const { output } = await vulnerabilitiesListCommand(
      undefined,
      { ...opts, json: true },
      {},
      deps,
    );
    const rows = JSON.parse(output) as { advisoryId: string }[];
    expect(rows.map((r) => r.advisoryId)).toEqual(['GHSA-fr5h-rqp8-mj6g', 'GHSA-35jh-r3h4-6jhm']);
  });
});

describe('describeEvent for vulnerabilities', () => {
  it('names the package, the advisory and what happened', () => {
    expect(
      describeEvent({
        type: 'vulnerability.found',
        details: { name: 'lodash', version: '4.17.20', advisoryId: 'GHSA-x', severity: 'high' },
      }),
    ).toBe('lodash 4.17.20: GHSA-x (high)');
    expect(
      describeEvent({
        type: 'vulnerability.resolved',
        details: {
          name: 'lodash',
          version: '4.17.20',
          advisoryId: 'GHSA-x',
          resolution: 'upgraded',
          newVersion: '4.17.21',
        },
      }),
    ).toBe('lodash 4.17.20: GHSA-x upgraded to 4.17.21');
  });
});
