import { PGlite } from '@electric-sql/pglite';
import { loadConfig } from '@peregrine/config';
import { parseReading, type ReadingV1Input } from '@peregrine/schema';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgentToken, verifyAgentToken } from './agent-tokens.js';
import { MIGRATIONS_FOLDER, type Schema } from './database.js';
import { findComponents, listEvents, listInventory, listServers } from './queries.js';
import { storeReading } from './readings.js';
import * as schema from './schema.js';
import { detectSilentAgents } from './silence.js';
import { applySync } from './sync.js';

const EXAMPLE = new URL('../../../examples/config', import.meta.url).pathname;

let client: PGlite;
let db: PgliteDatabase<Schema>;
let sequence = 0;

beforeEach(async () => {
  client = new PGlite();
  db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  const { config } = await loadConfig(EXAMPLE);
  if (!config) throw new Error('example configuration is invalid');
  await applySync(db, config);

  await report('shop-frontend', 'web-1', '2026-12-19T10:00:00Z', [
    { ecosystem: 'npm', name: 'next', version: '15.5.7', location: '/srv/shop' },
    { ecosystem: 'npm', name: '@sentry/nextjs', version: '10.17.0', location: '/srv/shop' },
  ]);
  await report('shop-frontend', 'web-2', '2026-12-19T10:00:00Z', [
    { ecosystem: 'npm', name: 'next', version: '14.1.0', location: '/srv/shop' },
  ]);
  await report('corporate-site', 'author', '2026-12-19T10:00:00Z', [
    { ecosystem: 'npm', name: 'next', version: '15.2.0-canary.1', location: '/srv/preview' },
    { ecosystem: 'maven', name: 'org.apache.commons:commons-text', version: '1.9' },
  ]);
});

afterEach(async () => {
  await client.close();
});

async function report(
  projectId: string,
  serverId: string,
  collectedAt: string,
  components: ReadingV1Input['components'],
) {
  sequence++;
  const { token } = await createAgentToken(db, projectId, serverId);
  const verified = await verifyAgentToken(db, token);
  if (!verified.ok) throw new Error('token rejected');
  const result = parseReading({
    version: 1,
    readingId: `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`,
    collectedAt,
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
  await storeReading(db, verified.agent, result.reading, new Date(collectedAt));
}

const where = (rows: { projectId: string; serverId: string; version: string }[]) =>
  rows.map((r) => `${r.projectId}/${r.serverId} ${r.version}`);

describe('findComponents', () => {
  it('answers where a package runs below a version, lowest first', async () => {
    expect(where(await findComponents(db, { name: 'next', below: '15.2.0' }))).toEqual([
      'shop-frontend/web-2 14.1.0',
      'corporate-site/author 15.2.0-canary.1',
    ]);
    expect(where(await findComponents(db, { name: 'next', atLeast: '15.2.0' }))).toEqual([
      'shop-frontend/web-1 15.5.7',
    ]);
  });

  it('finds by full name or by PURL without version', async () => {
    expect(where(await findComponents(db, { name: '@sentry/nextjs' }))).toEqual([
      'shop-frontend/web-1 10.17.0',
    ]);
    expect(
      where(await findComponents(db, { name: 'pkg:maven/org.apache.commons/commons-text' })),
    ).toEqual(['corporate-site/author 1.9']);
    expect(await findComponents(db, { name: 'next', ecosystem: 'maven' })).toEqual([]);
  });

  it('leaves out servers removed from the configuration', async () => {
    await db.update(schema.projects).set({ archivedAt: new Date() });

    expect(await findComponents(db, { name: 'next' })).toEqual([]);
  });
});

describe('listInventory', () => {
  it('lists a project’s components by server', async () => {
    const rows = await listInventory(db, { projectId: 'shop-frontend' });

    expect(rows.map((r) => `${r.serverId} ${r.purl}`)).toEqual([
      'web-1 pkg:npm/%40sentry/nextjs@10.17.0',
      'web-1 pkg:npm/next@15.5.7',
      'web-2 pkg:npm/next@14.1.0',
    ]);
  });
});

describe('listServers', () => {
  it('shows which servers report, which are silent and which never reported', async () => {
    await detectSilentAgents(
      db,
      (projectId) => (projectId === 'corporate-site' ? 60 : 3600),
      new Date('2026-12-19T10:05:00Z'),
    );

    const servers = await listServers(db);

    const summary = Object.fromEntries(
      servers.map((s) => [`${s.projectId}/${s.serverId}`, [s.status, s.components]]),
    );
    expect(summary).toMatchObject({
      'shop-frontend/web-1': ['reporting', 2],
      'shop-frontend/web-2': ['reporting', 1],
      'corporate-site/author': ['silent', 2],
      'corporate-site/publish-1': ['never', 0],
    });
    expect(servers.find((s) => s.serverId === 'web-1')?.agent).toBe('peregrine-agent 0.1.0');
  });
});

describe('listEvents', () => {
  it('lists events newest first, filtered by type and time', async () => {
    await detectSilentAgents(db, () => 60, new Date('2026-12-19T10:05:00Z'));

    const silent = await listEvents(db, { types: ['agent.silent'], projectId: 'shop-frontend' });
    const recent = await listEvents(db, { since: new Date('2026-12-19T10:01:00Z') });

    expect(silent.map((e) => e.serverId).sort()).toEqual(['web-1', 'web-2']);
    expect(recent.every((e) => e.type === 'agent.silent')).toBe(true);
    expect(recent).toHaveLength(3);
    expect((await listEvents(db, { limit: 2 })).length).toBe(2);
  });
});
