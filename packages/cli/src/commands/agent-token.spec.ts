import { PGlite } from '@electric-sql/pglite';
import { loadConfig } from '@peregrine/config';
import { applySync, MIGRATIONS_FOLDER, schema, verifyAgentToken } from '@peregrine/db';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  parseDuration,
  tokenCreateCommand,
  tokenListCommand,
  tokenRevokeCommand,
  tokenRotateCommand,
} from './agent-token.js';
import type { DatabaseDependencies } from './shared.js';

const EXAMPLE = new URL('../../../../examples/config', import.meta.url).pathname;
const NOW = new Date('2026-12-18T10:00:00Z');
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

function tokenIn(output: string): string {
  const token = /pgr_[\w-]{43}/.exec(output)?.[0];
  if (!token) throw new Error(`no token in:\n${output}`);
  return token;
}

describe('peregrine agent token', () => {
  it('create prints a working token once', async () => {
    const { ok, output } = await tokenCreateCommand('shop-frontend', 'web-1', opts, {}, deps);

    expect(ok).toBe(true);
    expect(output).toContain('Agent token for shop-frontend/web-1:');
    expect(output).toContain('it cannot be shown again');
    expect((await verifyAgentToken(db, tokenIn(output))).ok).toBe(true);
  });

  it('create explains an unknown server', async () => {
    const { ok, output } = await tokenCreateCommand('shop-frontend', 'web-9', opts, {}, deps);

    expect(ok).toBe(false);
    expect(output).toMatch(/^✗ Server shop-frontend\/web-9 does not exist/);
  });

  it('rotate keeps the previous token for the grace period', async () => {
    const first = tokenIn(
      (await tokenCreateCommand('shop-frontend', 'web-1', opts, {}, deps)).output,
    );

    const { ok, output } = await tokenRotateCommand(
      'shop-frontend',
      'web-1',
      { ...opts, grace: '2h' },
      {},
      deps,
    );

    expect(ok).toBe(true);
    expect(output).toContain('1 previous token(s) keep working until 2026-12-18T12:00:00.000Z.');
    expect(tokenIn(output)).not.toBe(first);
    expect((await verifyAgentToken(db, first, new Date('2026-12-18T12:00:01Z'))).ok).toBe(false);
  });

  it('rotate rejects a malformed grace period', async () => {
    const { ok, output } = await tokenRotateCommand(
      'shop-frontend',
      'web-1',
      { ...opts, grace: 'tomorrow' },
      {},
      deps,
    );

    expect(ok).toBe(false);
    expect(output).toContain('--grace');
  });

  it('list shows prefixes, never tokens, and hides revoked ones unless asked', async () => {
    const created = await tokenCreateCommand('shop-frontend', 'web-1', opts, {}, deps);
    const token = tokenIn(created.output);
    await tokenCreateCommand('corporate-site', 'author', opts, {}, deps);
    await tokenRevokeCommand(token.slice(0, 12), opts, {}, deps);

    const active = await tokenListCommand(undefined, opts, {}, deps);
    const all = await tokenListCommand('shop-frontend', { ...opts, all: true }, {}, deps);

    expect(active.output.split('\n')).toHaveLength(2);
    expect(active.output).toContain('corporate-site/author  active');
    expect(all.output).toContain(`${token.slice(0, 12)}  shop-frontend/web-1  revoked`);
    expect(all.output).not.toContain(token);
  });

  it('requires a database URL', async () => {
    expect(await tokenListCommand(undefined, {}, {}, deps)).toEqual({
      ok: false,
      output: '✗ Pass --database-url or set DATABASE_URL.',
    });
  });
});

describe('parseDuration', () => {
  it('reads seconds, minutes, hours, days and 0', () => {
    expect(['0', '30s', '15m', '24h', '7d', '1w', '01h'].map(parseDuration)).toEqual([
      0,
      30,
      900,
      86_400,
      604_800,
      undefined,
      undefined,
    ]);
  });
});
