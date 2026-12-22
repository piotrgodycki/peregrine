import { PGlite } from '@electric-sql/pglite';
import { loadConfig } from '@peregrine/config';
import { applySync, MIGRATIONS_FOLDER, schema, verifyPersonToken } from '@peregrine/db';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  personTokenCreateCommand,
  personTokenListCommand,
  personTokenRevokeCommand,
} from './person-token.js';
import type { DatabaseDependencies } from './shared.js';

const EXAMPLE = new URL('../../../../examples/config', import.meta.url).pathname;
const NOW = new Date('2026-12-20T10:00:00Z');
const opts = { databaseUrl: 'postgres://test' };

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let deps: DatabaseDependencies;

beforeEach(async () => {
  client = new PGlite();
  db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  const { config } = await loadConfig(EXAMPLE);
  if (!config) throw new Error('example config should load');
  await applySync(db, config);
  deps = { openDatabase: () => ({ db, close: () => Promise.resolve() }), now: () => NOW };
});

afterEach(async () => {
  await client.close();
});

describe('peregrine person token', () => {
  it('issues, lists and revokes a token', async () => {
    const created = await personTokenCreateCommand('anna', opts, {}, deps);
    const token = /pgp_[\w-]{43}/.exec(created.output)?.[0] ?? '';
    expect(created.output).toContain('Person token for anna:');
    expect(await verifyPersonToken(db, token)).toMatchObject({ personId: 'anna' });

    const listed = await personTokenListCommand(undefined, opts, {}, deps);
    expect(listed.output).toMatch(/^PREFIX\s+PERSON\s+CREATED\s+LAST USED\s+REVOKED\n/);
    expect(listed.output).toContain(token.slice(0, 12));

    expect((await personTokenRevokeCommand(token.slice(0, 12), opts, {}, deps)).output).toBe(
      `✓ Token ${token.slice(0, 12)} of anna revoked.`,
    );
    expect((await personTokenListCommand('anna', opts, {}, deps)).output).toBe('No person tokens.');
    expect(await verifyPersonToken(db, token)).toBeUndefined();
  });

  it('explains a person who is not in the configuration', async () => {
    expect(await personTokenCreateCommand('nobody', opts, {}, deps)).toEqual({
      ok: false,
      output:
        '✗ "nobody" is not a person in the deployed configuration; add them to people.yaml first.',
    });
  });
});
