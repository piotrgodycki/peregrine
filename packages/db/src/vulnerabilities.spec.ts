import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { loadConfig } from '@peregrine/config';
import { parseReading, type ReadingV1Input } from '@peregrine/schema';
import {
  type Advisory,
  type OsvClient,
  type PackageQuery,
  parseAdvisory,
} from '@peregrine/vulnerabilities';
import { asc, isNull } from 'drizzle-orm';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgentToken, verifyAgentToken } from './agent-tokens.js';
import { MIGRATIONS_FOLDER, type Schema } from './database.js';
import { storeReading } from './readings.js';
import * as schema from './schema.js';
import { applySync } from './sync.js';
import { listFindings, scanVulnerabilities } from './vulnerabilities.js';

const EXAMPLE = new URL('../../../examples/config', import.meta.url).pathname;
const FIXTURES = new URL('../../vulnerabilities/src/fixtures/', import.meta.url);
const HOUR = 3600;

function advisory(id: string, changes: Record<string, unknown> = {}): Advisory {
  const record = JSON.parse(readFileSync(new URL(`${id}.json`, FIXTURES), 'utf8')) as object;
  return parseAdvisory({ ...record, ...changes });
}

/** OSV stand-in: package versions mapped to advisory ids, counting what it is asked. */
class FakeOsv implements OsvClient {
  readonly queried: PackageQuery[] = [];
  readonly fetched: string[] = [];
  readonly advisories = new Map<string, Advisory>([
    ['GHSA-fr5h-rqp8-mj6g', advisory('GHSA-fr5h-rqp8-mj6g')],
    ['GHSA-35jh-r3h4-6jhm', advisory('GHSA-35jh-r3h4-6jhm')],
    ['GHSA-599f-7c49-w659', advisory('GHSA-599f-7c49-w659')],
    ['GHSA-wf5p-g6vw-rhxx', advisory('GHSA-wf5p-g6vw-rhxx')],
  ]);
  affected = new Map<string, string[]>([
    ['npm|next|14.1.0', ['GHSA-fr5h-rqp8-mj6g']],
    ['npm|lodash|4.17.20', ['GHSA-35jh-r3h4-6jhm']],
    ['Maven|org.apache.commons:commons-text|1.9', ['GHSA-599f-7c49-w659']],
    ['npm|axios|1.5.1', ['GHSA-wf5p-g6vw-rhxx']],
  ]);

  queryBatch(queries: PackageQuery[]) {
    this.queried.push(...queries);
    return Promise.resolve(
      queries.map((q) =>
        (this.affected.get(`${q.ecosystem}|${q.name}|${q.version}`) ?? []).map((id) => ({
          id,
          modified: this.advisories.get(id)?.modified ?? '',
        })),
      ),
    );
  }

  getAdvisory(id: string) {
    this.fetched.push(id);
    const found = this.advisories.get(id);
    return found ? Promise.resolve(found) : Promise.reject(new Error(`no ${id}`));
  }
}

let client: PGlite;
let db: PgliteDatabase<Schema>;
let osv: FakeOsv;
let sequence = 0;

beforeEach(async () => {
  client = new PGlite();
  db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  const { config } = await loadConfig(EXAMPLE);
  if (!config) throw new Error('example configuration is invalid');
  await applySync(db, config);
  osv = new FakeOsv();
});

afterEach(async () => {
  await client.close();
});

async function report(
  serverId: string,
  collectedAt: string,
  components: ReadingV1Input['components'],
) {
  sequence++;
  const { token } = await createAgentToken(db, 'shop-frontend', serverId);
  const verified = await verifyAgentToken(db, token);
  if (!verified.ok) throw new Error('token rejected');
  const result = parseReading({
    version: 1,
    readingId: `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`,
    collectedAt,
    agent: { name: 'test', version: '0' },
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
  await storeReading(db, verified.agent, result.reading, new Date(collectedAt));
}

const vulnerable: ReadingV1Input['components'] = [
  { ecosystem: 'npm', name: 'next', version: '14.1.0', location: '/srv/shop' },
  { ecosystem: 'npm', name: 'lodash', version: '4.17.20', location: '/srv/shop' },
  { ecosystem: 'npm', name: 'zod', version: '4.1.12', location: '/srv/shop' },
  { ecosystem: 'wordpress-plugin', name: 'contact-form-7', version: '5.3.1' },
];

const scan = (at: string) =>
  scanVulnerabilities(db, osv, { now: new Date(at), cacheTtlSeconds: 12 * HOUR });

const vulnerabilityEvents = async () =>
  (await db.select().from(schema.events).orderBy(asc(schema.events.id)))
    .filter((e) => e.type.startsWith('vulnerability.'))
    .map((e) => [e.type, (e.details as { advisoryId: string }).advisoryId]);

describe('scanVulnerabilities', () => {
  it('finds advisories for components in the inventory', async () => {
    await report('web-1', '2026-12-19T10:00:00Z', vulnerable);

    const summary = await scan('2026-12-19T10:01:00Z');

    expect(summary).toEqual({
      checked: 3,
      cached: 0,
      advisoriesFetched: 2,
      advisoryErrors: 0,
      found: 2,
      resolved: 0,
    });
    expect(osv.queried.map((q) => `${q.ecosystem} ${q.name}@${q.version}`).sort()).toEqual([
      'npm lodash@4.17.20',
      'npm next@14.1.0',
      'npm zod@4.1.12',
    ]);
    const findings = await listFindings(db);
    expect(findings).toMatchObject([
      {
        projectId: 'shop-frontend',
        serverId: 'web-1',
        name: 'next',
        version: '14.1.0',
        advisoryId: 'GHSA-fr5h-rqp8-mj6g',
        aliases: ['CVE-2024-34351'],
        severity: 'high',
        fixedVersions: ['14.1.1'],
        summary: 'Next.js Server-Side Request Forgery in Server Actions',
      },
      { name: 'lodash', advisoryId: 'GHSA-35jh-r3h4-6jhm', fixedVersions: ['4.17.21'] },
    ]);
    expect(await vulnerabilityEvents()).toEqual([
      ['vulnerability.found', 'GHSA-35jh-r3h4-6jhm'],
      ['vulnerability.found', 'GHSA-fr5h-rqp8-mj6g'],
    ]);
  });

  it('offers only fixed versions newer than the installed one', async () => {
    // GHSA-wf5p-g6vw-rhxx is fixed in 0.28.0 for the 0.x line and in 1.6.0 for 1.x.
    await report('web-1', '2026-12-19T10:00:00Z', [
      { ecosystem: 'npm', name: 'axios', version: '1.5.1', location: '/srv/shop' },
    ]);

    await scan('2026-12-19T10:01:00Z');

    expect(await listFindings(db)).toMatchObject([{ name: 'axios', fixedVersions: ['1.6.0'] }]);
  });

  it('asks OSV again only after the cache period and reports a finding once', async () => {
    await report('web-1', '2026-12-19T10:00:00Z', vulnerable);
    await report('web-2', '2026-12-19T10:00:00Z', vulnerable.slice(0, 1));

    await scan('2026-12-19T10:01:00Z');
    const cached = await scan('2026-12-19T15:00:00Z');
    const expired = await scan('2026-12-19T23:00:00Z');

    expect(osv.queried).toHaveLength(6);
    expect(cached).toMatchObject({ checked: 0, cached: 3, advisoriesFetched: 0, found: 0 });
    expect(expired).toMatchObject({ checked: 3, advisoriesFetched: 0, found: 0 });
    expect((await listFindings(db)).map((f) => `${f.serverId} ${f.name}`)).toEqual([
      'web-1 next',
      'web-2 next',
      'web-1 lodash',
    ]);
  });

  it('resolves findings when a component is upgraded or removed', async () => {
    await report('web-1', '2026-12-19T10:00:00Z', vulnerable);
    await scan('2026-12-19T10:01:00Z');

    await report('web-1', '2026-12-19T11:00:00Z', [
      { ecosystem: 'npm', name: 'next', version: '14.1.1', location: '/srv/shop' },
    ]);
    const summary = await scan('2026-12-19T11:01:00Z');

    expect(summary).toMatchObject({ found: 0, resolved: 2 });
    expect(await listFindings(db)).toEqual([]);
    const resolved = await db.select().from(schema.findings).orderBy(asc(schema.findings.name));
    expect(resolved.map((f) => [f.name, f.resolution])).toEqual([
      ['lodash', 'removed'],
      ['next', 'upgraded'],
    ]);
    expect((await vulnerabilityEvents()).slice(2)).toEqual([
      ['vulnerability.resolved', 'GHSA-35jh-r3h4-6jhm'],
      ['vulnerability.resolved', 'GHSA-fr5h-rqp8-mj6g'],
    ]);
  });

  it('resolves findings of a withdrawn advisory', async () => {
    await report('web-1', '2026-12-19T10:00:00Z', vulnerable.slice(0, 1));
    await scan('2026-12-19T10:01:00Z');
    osv.advisories.set(
      'GHSA-fr5h-rqp8-mj6g',
      advisory('GHSA-fr5h-rqp8-mj6g', {
        modified: '2026-12-20T00:00:00Z',
        withdrawn: '2026-12-20T00:00:00Z',
      }),
    );

    const summary = await scan('2026-12-20T13:00:00Z');

    expect(summary).toMatchObject({ advisoriesFetched: 1, resolved: 1 });
    const [finding] = await db.select().from(schema.findings);
    expect(finding?.resolution).toBe('no-longer-affected');
  });

  it('keeps findings when OSV fails for an advisory, and tries it again next time', async () => {
    await report('web-1', '2026-12-19T10:00:00Z', vulnerable.slice(0, 1));
    osv.advisories.delete('GHSA-fr5h-rqp8-mj6g');

    const failed = await scan('2026-12-19T10:01:00Z');
    osv.advisories.set('GHSA-fr5h-rqp8-mj6g', advisory('GHSA-fr5h-rqp8-mj6g'));
    const retried = await scan('2026-12-19T10:02:00Z');

    expect(failed).toMatchObject({ advisoryErrors: 1, found: 0 });
    expect(retried).toMatchObject({ checked: 0, advisoriesFetched: 1, found: 1 });
  });

  it('leaves out servers removed from the configuration', async () => {
    await report('web-1', '2026-12-19T10:00:00Z', vulnerable);
    await scan('2026-12-19T10:01:00Z');
    await db.update(schema.servers).set({ archivedAt: new Date('2026-12-19T10:30:00Z') });

    await scan('2026-12-19T11:00:00Z');

    expect(await listFindings(db)).toEqual([]);
    expect(
      await db.select().from(schema.findings).where(isNull(schema.findings.resolvedAt)),
    ).toEqual([]);
  });

  it('filters open findings by project and minimum severity', async () => {
    await report('web-1', '2026-12-19T10:00:00Z', vulnerable);
    await scan('2026-12-19T10:01:00Z');

    expect(await listFindings(db, { projectId: 'corporate-site' })).toEqual([]);
    expect((await listFindings(db, { minSeverity: 'critical' })).length).toBe(0);
    expect((await listFindings(db, { minSeverity: 'high' })).length).toBe(2);
  });
});
