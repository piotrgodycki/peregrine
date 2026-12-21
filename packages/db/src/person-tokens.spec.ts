import { PGlite } from '@electric-sql/pglite';
import { loadConfig } from '@peregrine/config';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MIGRATIONS_FOLDER } from './database.js';
import {
  createPersonToken,
  findPersonByToken,
  listPersonTokens,
  revokePersonToken,
  verifyPersonToken,
} from './person-tokens.js';
import * as schema from './schema.js';
import { applySync } from './sync.js';

const EXAMPLE = new URL('../../../examples/config', import.meta.url).pathname;

let client: PGlite;
let db: PgliteDatabase<typeof schema>;

beforeEach(async () => {
  client = new PGlite();
  db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  const loaded = await loadConfig(EXAMPLE);
  if (!loaded.config) throw new Error('example configuration is invalid');
  await applySync(db, loaded.config);
});

afterEach(async () => {
  await client.close();
});

describe('person tokens', () => {
  it('issues a token that identifies its person until it is revoked', async () => {
    const issued = await createPersonToken(db, 'anna');
    expect(issued.token).toMatch(/^pgp_[A-Za-z0-9_-]{43}$/);

    const now = new Date('2026-12-20T10:00:00Z');
    expect(await verifyPersonToken(db, issued.token, now)).toEqual({
      personId: 'anna',
      name: expect.any(String) as unknown,
    });
    expect(await listPersonTokens(db, { personId: 'anna' })).toMatchObject([
      { prefix: issued.prefix, lastUsedAt: now, revokedAt: null },
    ]);
    // Only the hash is stored.
    const rows = await db.select().from(schema.personTokens);
    expect(JSON.stringify(rows)).not.toContain(issued.token);

    await revokePersonToken(db, issued.prefix);
    expect(await verifyPersonToken(db, issued.token)).toBeUndefined();
  });

  it('refuses unknown people and malformed or unknown tokens', async () => {
    await expect(createPersonToken(db, 'nobody')).rejects.toThrow('"nobody" is not a person');
    expect(await verifyPersonToken(db, 'pgr_agent-token')).toBeUndefined();
    expect(await verifyPersonToken(db, `pgp_${'a'.repeat(43)}`)).toBeUndefined();
    await expect(revokePersonToken(db, 'pgp_missing')).rejects.toThrow('No person token matches');
  });

  it('finds the person of a token without recording its use', async () => {
    const issued = await createPersonToken(db, 'anna');
    expect(await findPersonByToken(db, issued.token)).toMatchObject({ personId: 'anna' });
    expect(await listPersonTokens(db, { personId: 'anna' })).toMatchObject([{ lastUsedAt: null }]);
    expect(await findPersonByToken(db, 'not-a-token')).toBeUndefined();
  });
});
