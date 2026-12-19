import { PGlite } from '@electric-sql/pglite';
import { loadConfig } from '@peregrine/config';
import { parseReading, type Reading, type ReadingV1Input } from '@peregrine/schema';
import { asc, eq } from 'drizzle-orm';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type AuthenticatedAgent, createAgentToken, verifyAgentToken } from './agent-tokens.js';
import { MIGRATIONS_FOLDER, type Schema } from './database.js';
import { storeReading } from './readings.js';
import * as schema from './schema.js';
import { applySync } from './sync.js';

const EXAMPLE = new URL('../../../examples/config', import.meta.url).pathname;

let client: PGlite;
let db: PgliteDatabase<Schema>;
let agent: AuthenticatedAgent;
let sequence = 0;

beforeEach(async () => {
  client = new PGlite();
  db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  const { config } = await loadConfig(EXAMPLE);
  if (!config) throw new Error('example configuration is invalid');
  await applySync(db, config);
  const { token } = await createAgentToken(db, 'shop-frontend', 'web-1');
  const verified = await verifyAgentToken(db, token);
  if (!verified.ok) throw new Error('token rejected');
  agent = verified.agent;
});

afterEach(async () => {
  await client.close();
});

function reading(collectedAt: string, changes: Partial<ReadingV1Input> = {}): Reading {
  sequence++;
  const result = parseReading({
    version: 1,
    readingId: `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`,
    collectedAt,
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
    processes: [{ name: 'shop-web', status: 'running' }],
    ...changes,
  });
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result.reading;
}

const inventory = () =>
  db
    .select()
    .from(schema.inventoryComponents)
    .orderBy(asc(schema.inventoryComponents.ecosystem), asc(schema.inventoryComponents.name));
const events = () => db.select().from(schema.events).orderBy(asc(schema.events.id));

describe('storeReading keeps the inventory', () => {
  it('creates it from the first reading with a single event', async () => {
    const result = await storeReading(
      db,
      agent,
      reading('2026-12-19T10:00:00Z'),
      new Date('2026-12-19T10:00:02Z'),
    );

    expect(result).toMatchObject({ status: 'accepted', inventory: 'updated', events: 1 });
    expect((await inventory()).map((c) => [c.purl, c.location])).toEqual([
      ['pkg:npm/lodash@4.17.21', '/srv/shop'],
      ['pkg:npm/next@15.1.0', '/srv/shop'],
      ['pkg:generic/node@22.20.0', ''],
    ]);
    expect(await events()).toMatchObject([
      {
        projectId: 'shop-frontend',
        serverId: 'web-1',
        type: 'agent.first_reading',
        occurredAt: new Date('2026-12-19T10:00:00Z'),
        details: { components: 3, processes: 1 },
      },
    ]);
    const [status] = await db.select().from(schema.serverStatus);
    expect(status).toMatchObject({
      lastCollectedAt: new Date('2026-12-19T10:00:00Z'),
      lastReceivedAt: new Date('2026-12-19T10:00:02Z'),
      agentName: 'test',
      silentSince: null,
    });
  });

  it('records changes between readings and keeps when a component was first seen', async () => {
    await storeReading(
      db,
      agent,
      reading('2026-12-19T10:00:00Z'),
      new Date('2026-12-19T10:00:01Z'),
    );

    const result = await storeReading(
      db,
      agent,
      reading('2026-12-19T10:01:00Z', {
        components: [{ ecosystem: 'npm', name: 'next', version: '15.5.7', location: '/srv/shop' }],
        processes: [{ name: 'shop-web', status: 'failed' }],
      }),
      new Date('2026-12-19T10:01:01Z'),
    );

    expect(result).toMatchObject({ inventory: 'updated', events: 3 });
    expect((await events()).slice(1).map((e) => e.type)).toEqual([
      'component.removed',
      'component.version_changed',
      'process.stopped',
    ]);
    const next = (await inventory()).find((c) => c.name === 'next');
    expect(next).toMatchObject({
      version: '15.5.7',
      purl: 'pkg:npm/next@15.5.7',
      firstSeenAt: new Date('2026-12-19T10:00:01Z'),
      versionChangedAt: new Date('2026-12-19T10:01:01Z'),
      lastSeenAt: new Date('2026-12-19T10:01:01Z'),
    });
    expect((await inventory()).map((c) => c.name)).toEqual(['next', 'node']);
  });

  it('stores a late reading without letting it roll the inventory back', async () => {
    await storeReading(
      db,
      agent,
      reading('2026-12-19T10:05:00Z'),
      new Date('2026-12-19T10:05:01Z'),
    );

    const late = await storeReading(
      db,
      agent,
      reading('2026-12-19T10:00:00Z', {
        components: [{ ecosystem: 'npm', name: 'next', version: '14.0.0', location: '/srv/shop' }],
      }),
      new Date('2026-12-19T10:06:00Z'),
    );

    expect(late).toMatchObject({ status: 'accepted', inventory: 'stale', events: 0 });
    expect((await inventory()).find((c) => c.name === 'next')?.version).toBe('15.1.0');
    const [status] = await db.select().from(schema.serverStatus);
    expect(status?.lastCollectedAt).toEqual(new Date('2026-12-19T10:05:00Z'));
    expect(status?.lastReceivedAt).toEqual(new Date('2026-12-19T10:06:00Z'));
  });

  it('adds nothing for a duplicate', async () => {
    const first = reading('2026-12-19T10:00:00Z');
    await storeReading(db, agent, first);

    expect(await storeReading(db, agent, first)).toMatchObject({ status: 'duplicate', events: 0 });
    expect(await events()).toHaveLength(1);
  });

  it('marks a silent agent as resumed when it reports again', async () => {
    await storeReading(
      db,
      agent,
      reading('2026-12-19T10:00:00Z'),
      new Date('2026-12-19T10:00:01Z'),
    );
    await db
      .update(schema.serverStatus)
      .set({ silentSince: new Date('2026-12-19T10:20:00Z') })
      .where(eq(schema.serverStatus.serverId, 'web-1'));

    await storeReading(
      db,
      agent,
      reading('2026-12-19T10:30:00Z'),
      new Date('2026-12-19T10:30:00Z'),
    );

    const resumed = (await events()).find((e) => e.type === 'agent.resumed');
    expect(resumed).toMatchObject({
      occurredAt: new Date('2026-12-19T10:30:00Z'),
      details: { silentSince: '2026-12-19T10:20:00.000Z', silentForSeconds: 600 },
    });
    const [status] = await db.select().from(schema.serverStatus);
    expect(status?.silentSince).toBeNull();
  });
});
