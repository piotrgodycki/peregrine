import { PGlite } from '@electric-sql/pglite';
import { loadConfig } from '@peregrine/config';
import { parseReading, type Reading } from '@peregrine/schema';
import { and, eq } from 'drizzle-orm';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createAgentToken,
  hashAgentToken,
  isAgentTokenFormat,
  listAgentTokens,
  revokeAgentToken,
  rotateAgentToken,
  verifyAgentToken,
} from './agent-tokens.js';
import { MIGRATIONS_FOLDER, type Schema } from './database.js';
import { storeReading } from './readings.js';
import * as schema from './schema.js';
import { applySync } from './sync.js';

const EXAMPLE = new URL('../../../examples/config', import.meta.url).pathname;

let client: PGlite;
let db: PgliteDatabase<Schema>;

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

describe('agent tokens', () => {
  it('are random, shown once and stored only as a hash', async () => {
    const issued = await createAgentToken(db, 'shop-frontend', 'web-1');

    expect(isAgentTokenFormat(issued.token)).toBe(true);
    expect(issued.prefix).toBe(issued.token.slice(0, 12));
    const [row] = await db.select().from(schema.agentTokens);
    expect(row?.tokenHash).toBe(hashAgentToken(issued.token));
    expect(JSON.stringify(row)).not.toContain(issued.token);
    expect((await createAgentToken(db, 'shop-frontend', 'web-1')).token).not.toBe(issued.token);
  });

  it('can only be created for servers in the deployed configuration', async () => {
    await expect(createAgentToken(db, 'shop-frontend', 'web-9')).rejects.toThrow(
      'Server shop-frontend/web-9 does not exist',
    );

    await db
      .update(schema.servers)
      .set({ archivedAt: new Date() })
      .where(and(eq(schema.servers.projectId, 'shop-frontend'), eq(schema.servers.id, 'web-2')));
    await expect(createAgentToken(db, 'shop-frontend', 'web-2')).rejects.toThrow('is archived');
  });

  it('resolve to the server they were issued for', async () => {
    const { token, id } = await createAgentToken(db, 'corporate-site', 'publish-1');

    expect(await verifyAgentToken(db, token)).toEqual({
      ok: true,
      agent: {
        tokenId: id,
        projectId: 'corporate-site',
        serverId: 'publish-1',
        hostname: 'aem-publish-1.example.com',
      },
    });
    expect(await verifyAgentToken(db, 'Bearer nonsense')).toEqual({
      ok: false,
      reason: 'malformed',
    });
    expect(await verifyAgentToken(db, `pgr_${'A'.repeat(43)}`)).toEqual({
      ok: false,
      reason: 'unknown',
    });
  });

  it('stop working when the server is archived', async () => {
    const { token } = await createAgentToken(db, 'shop-frontend', 'web-1');
    await db.update(schema.projects).set({ archivedAt: new Date() });

    expect(await verifyAgentToken(db, token)).toEqual({ ok: false, reason: 'archived' });
  });

  it('keep the old token working for the grace period after a rotation', async () => {
    const now = new Date('2026-12-18T10:00:00Z');
    const old = await createAgentToken(db, 'shop-frontend', 'web-1');

    const rotated = await rotateAgentToken(db, 'shop-frontend', 'web-1', {
      graceSeconds: 3600,
      now,
    });

    expect(rotated.previousCount).toBe(1);
    expect(rotated.previousValidUntil).toEqual(new Date('2026-12-18T11:00:00Z'));
    const at = (iso: string) => new Date(iso);
    expect((await verifyAgentToken(db, old.token, at('2026-12-18T10:59:00Z'))).ok).toBe(true);
    expect(await verifyAgentToken(db, old.token, at('2026-12-18T11:00:00Z'))).toEqual({
      ok: false,
      reason: 'revoked',
    });
    expect((await verifyAgentToken(db, rotated.token, at('2026-12-19T00:00:00Z'))).ok).toBe(true);

    const statuses = (await listAgentTokens(db, { now })).map((t) => [t.prefix, t.status]);
    expect(statuses).toEqual([
      [old.prefix, 'expiring'],
      [rotated.prefix, 'active'],
    ]);
  });

  it('revoke at once by prefix or id', async () => {
    const { token, prefix, id } = await createAgentToken(db, 'shop-frontend', 'web-1');
    const other = await createAgentToken(db, 'shop-frontend', 'web-2');

    expect((await revokeAgentToken(db, prefix)).status).toBe('revoked');
    expect(await verifyAgentToken(db, token)).toMatchObject({ ok: false, reason: 'revoked' });
    expect((await revokeAgentToken(db, other.id)).id).not.toBe(id);
    await expect(revokeAgentToken(db, 'pgr_missing')).rejects.toThrow('No agent token matches');
  });
});

describe('storeReading', () => {
  function reading(readingId: string): Reading {
    const result = parseReading({
      version: 1,
      readingId,
      collectedAt: '2026-12-18T10:00:00+01:00',
      agent: { name: 'peregrine-simulator', version: '0.0.0' },
      host: {
        hostname: 'shop-web-1.example.com',
        os: { platform: 'linux' },
        uptimeSeconds: 100,
        cpu: { cores: 2, load: [0, 0, 0] },
        memory: { totalBytes: 1, usedBytes: 1 },
      },
      components: [{ ecosystem: 'npm', name: 'next', version: '15.1.0' }],
    });
    if (!result.ok) throw new Error(JSON.stringify(result));
    return result.reading;
  }

  it('stores each reading once and records when the token was used', async () => {
    const { token } = await createAgentToken(db, 'shop-frontend', 'web-1');
    const verified = await verifyAgentToken(db, token);
    if (!verified.ok) throw new Error('token rejected');
    const id = '0d9f3c2e-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
    const now = new Date('2026-12-18T09:00:05Z');

    const first = await storeReading(db, verified.agent, reading(id), now);
    const again = await storeReading(db, verified.agent, reading(id), new Date());

    expect(first).toEqual({
      status: 'accepted',
      readingId: id,
      receivedAt: now,
      inventory: 'updated',
      events: 1,
    });
    expect(again).toEqual({
      status: 'duplicate',
      readingId: id,
      receivedAt: now,
      inventory: 'unchanged',
      events: 0,
    });
    const rows = await db.select().from(schema.readings);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      projectId: 'shop-frontend',
      serverId: 'web-1',
      formatVersion: 1,
      agentName: 'peregrine-simulator',
      collectedAt: new Date('2026-12-18T09:00:00Z'),
      payload: { components: [{ name: 'next', version: '15.1.0' }] },
    });
    const [tokenRow] = await db.select().from(schema.agentTokens);
    expect(tokenRow?.lastUsedAt).not.toBeNull();
  });

  it('keeps reading ids separate per server', async () => {
    const id = '0d9f3c2e-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
    for (const server of ['web-1', 'web-2']) {
      const { token } = await createAgentToken(db, 'shop-frontend', server);
      const verified = await verifyAgentToken(db, token);
      if (!verified.ok) throw new Error('token rejected');
      expect((await storeReading(db, verified.agent, reading(id))).status).toBe('accepted');
    }
  });
});
