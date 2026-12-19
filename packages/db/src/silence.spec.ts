import { PGlite } from '@electric-sql/pglite';
import { loadConfig } from '@peregrine/config';
import { parseReading, type Reading } from '@peregrine/schema';
import { asc } from 'drizzle-orm';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgentToken, verifyAgentToken } from './agent-tokens.js';
import { MIGRATIONS_FOLDER, type Schema } from './database.js';
import { storeReading } from './readings.js';
import * as schema from './schema.js';
import { detectSilentAgents } from './silence.js';
import { applySync } from './sync.js';

const EXAMPLE = new URL('../../../examples/config', import.meta.url).pathname;
const at = (iso: string) => new Date(iso);
const fifteenMinutes = () => 15 * 60;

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
});

afterEach(async () => {
  await client.close();
});

function reading(collectedAt: string): Reading {
  sequence++;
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
  });
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result.reading;
}

async function report(projectId: string, serverId: string, receivedAt: string) {
  const { token } = await createAgentToken(db, projectId, serverId);
  const verified = await verifyAgentToken(db, token);
  if (!verified.ok) throw new Error('token rejected');
  await storeReading(db, verified.agent, reading(receivedAt), at(receivedAt));
}

const silentEvents = async () =>
  (await db.select().from(schema.events).orderBy(asc(schema.events.id))).filter(
    (e) => e.type === 'agent.silent',
  );

describe('detectSilentAgents', () => {
  it('reports an agent once when it has been quiet for the threshold', async () => {
    await report('shop-frontend', 'web-1', '2026-12-19T10:00:00Z');
    await report('shop-frontend', 'web-2', '2026-12-19T10:10:00Z');

    const early = await detectSilentAgents(db, fifteenMinutes, at('2026-12-19T10:14:59Z'));
    const found = await detectSilentAgents(db, fifteenMinutes, at('2026-12-19T10:15:00Z'));
    const again = await detectSilentAgents(db, fifteenMinutes, at('2026-12-19T10:20:00Z'));

    expect(early).toEqual([]);
    expect(found).toEqual([{ projectId: 'shop-frontend', serverId: 'web-1' }]);
    expect(again).toEqual([]);
    expect(await silentEvents()).toMatchObject([
      {
        serverId: 'web-1',
        occurredAt: at('2026-12-19T10:15:00Z'),
        readingId: null,
        details: {
          lastReceivedAt: '2026-12-19T10:00:00.000Z',
          silentForSeconds: 900,
          thresholdSeconds: 900,
        },
      },
    ]);
  });

  it('uses the threshold of each project', async () => {
    await report('shop-frontend', 'web-1', '2026-12-19T10:00:00Z');
    await report('corporate-site', 'author', '2026-12-19T10:00:00Z');

    const found = await detectSilentAgents(
      db,
      (projectId) => (projectId === 'corporate-site' ? 300 : 3600),
      at('2026-12-19T10:06:00Z'),
    );

    expect(found).toEqual([{ projectId: 'corporate-site', serverId: 'author' }]);
  });

  it('ignores servers removed from the configuration', async () => {
    await report('shop-frontend', 'web-1', '2026-12-19T10:00:00Z');
    await db.update(schema.servers).set({ archivedAt: at('2026-12-19T10:01:00Z') });

    expect(await detectSilentAgents(db, fifteenMinutes, at('2026-12-19T11:00:00Z'))).toEqual([]);
  });

  it('reports again after the agent resumed and went quiet a second time', async () => {
    await report('shop-frontend', 'web-1', '2026-12-19T10:00:00Z');
    await detectSilentAgents(db, fifteenMinutes, at('2026-12-19T10:30:00Z'));
    await report('shop-frontend', 'web-1', '2026-12-19T11:00:00Z');

    await detectSilentAgents(db, fifteenMinutes, at('2026-12-19T11:20:00Z'));

    expect(await silentEvents()).toHaveLength(2);
  });
});
