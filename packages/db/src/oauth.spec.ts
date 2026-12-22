import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { loadConfig } from '@peregrine/config';
import { eq } from 'drizzle-orm';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MIGRATIONS_FOLDER } from './database.js';
import {
  createAuthorizationCode,
  exchangeAuthorizationCode,
  OAuthGrantError,
  refreshOAuthTokens,
  verifyOAuthAccessToken,
} from './oauth.js';
import {
  createPersonToken,
  type IssuedPersonToken,
  listPersonTokens,
  revokePersonToken,
  verifyPersonToken,
} from './person-tokens.js';
import * as schema from './schema.js';
import { applySync } from './sync.js';

const EXAMPLE = new URL('../../../examples/config', import.meta.url).pathname;
const START = new Date('2026-12-22T10:00:00Z');
const VERIFIER = 'v'.repeat(43);
const CLIENT = { clientId: 'client-1', redirectUri: 'https://claude.ai/api/mcp/auth_callback' };

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let personToken: IssuedPersonToken;

const later = (seconds: number) => new Date(START.getTime() + seconds * 1000);

beforeEach(async () => {
  client = new PGlite();
  db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  const loaded = await loadConfig(EXAMPLE);
  if (!loaded.config) throw new Error('example configuration is invalid');
  await applySync(db, loaded.config);
  personToken = await createPersonToken(db, 'anna');
});

afterEach(async () => {
  await client.close();
});

async function allow(now = START): Promise<string> {
  const codeChallenge = createHash('sha256').update(VERIFIER).digest('base64url');
  const code = await createAuthorizationCode(
    db,
    { ...CLIENT, personToken: personToken.token, codeChallenge },
    now,
  );
  if (!code) throw new Error('the person token should be valid');
  return code;
}

async function connect() {
  return exchangeAuthorizationCode(
    db,
    { ...CLIENT, code: await allow(), codeVerifier: VERIFIER },
    START,
  );
}

const refresh = (refreshToken: string, seconds: number, clientId = CLIENT.clientId) =>
  refreshOAuthTokens(db, { refreshToken, clientId }, later(seconds));

describe('OAuth connections', () => {
  it('gives an app tokens that act for the person for an hour', async () => {
    const tokens = await connect();

    expect(await verifyOAuthAccessToken(db, tokens.accessToken, later(3599))).toMatchObject({
      personId: 'anna',
    });
    expect(await listPersonTokens(db, { personId: 'anna' })).toMatchObject([
      { lastUsedAt: later(3599) },
    ]);
    expect(await verifyOAuthAccessToken(db, tokens.accessToken, later(3600))).toBeUndefined();

    // They open nothing else, and only their hashes are stored.
    expect(await verifyPersonToken(db, tokens.accessToken)).toBeUndefined();
    expect(await verifyOAuthAccessToken(db, tokens.refreshToken, START)).toBeUndefined();
    expect(await verifyOAuthAccessToken(db, personToken.token, START)).toBeUndefined();
    const stored = JSON.stringify(await db.select().from(schema.oauthTokens));
    expect(stored).not.toContain(tokens.accessToken);
    expect(stored).not.toContain(tokens.refreshToken);
  });

  it('issues no code for a person token that is not valid', async () => {
    await revokePersonToken(db, personToken.prefix);
    await expect(allow()).rejects.toThrow('should be valid');
  });

  it('exchanges a code only for its app, with its verifier and in time', async () => {
    const code = await allow();
    const exchange = (change: object, now = START) =>
      exchangeAuthorizationCode(db, { ...CLIENT, code, codeVerifier: VERIFIER, ...change }, now);

    await expect(exchange({ clientId: 'other' })).rejects.toThrow(OAuthGrantError);
    await expect(exchange({ redirectUri: 'http://localhost/' })).rejects.toThrow(OAuthGrantError);
    await expect(exchange({ codeVerifier: 'x'.repeat(43) })).rejects.toThrow(OAuthGrantError);
    await expect(exchange({}, later(60))).rejects.toThrow(OAuthGrantError);
    await expect(exchange({})).resolves.toMatchObject({ expiresInSeconds: 3600 });
  });

  it('ends the connection when a code is used twice', async () => {
    const code = await allow();
    const exchange = () =>
      exchangeAuthorizationCode(db, { ...CLIENT, code, codeVerifier: VERIFIER }, START);
    const tokens = await exchange();

    await expect(exchange()).rejects.toThrow(OAuthGrantError);
    expect(await verifyOAuthAccessToken(db, tokens.accessToken, START)).toBeUndefined();
  });

  it('replaces refresh tokens, which have no end date', async () => {
    const first = await connect();
    const year = 365 * 24 * 3600;
    const second = await refresh(first.refreshToken, year);

    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(await verifyOAuthAccessToken(db, second.accessToken, later(year))).toBeDefined();
    await expect(refresh(second.refreshToken, year, 'other')).rejects.toThrow(OAuthGrantError);

    // The app may repeat a refresh whose answer it lost.
    const repeated = await refresh(first.refreshToken, year + 60);
    await expect(refresh(second.refreshToken, year + 61)).resolves.toBeDefined();
    await expect(refresh(repeated.refreshToken, year + 61)).resolves.toBeDefined();
  });

  it('ends the connection when an old refresh token is used again', async () => {
    const first = await connect();
    const second = await refresh(first.refreshToken, 10);

    await expect(refresh(first.refreshToken, 71)).rejects.toThrow(OAuthGrantError);
    expect(await verifyOAuthAccessToken(db, second.accessToken, later(71))).toBeUndefined();
    await expect(refresh(second.refreshToken, 71)).rejects.toThrow(OAuthGrantError);
  });

  it('stops with the person token or the person', async () => {
    const tokens = await connect();
    await db.update(schema.people).set({ archivedAt: START }).where(eq(schema.people.id, 'anna'));
    expect(await verifyOAuthAccessToken(db, tokens.accessToken, START)).toBeUndefined();

    await db.update(schema.people).set({ archivedAt: null });
    expect(await verifyOAuthAccessToken(db, tokens.accessToken, START)).toBeDefined();

    await revokePersonToken(db, personToken.prefix);
    expect(await verifyOAuthAccessToken(db, tokens.accessToken, START)).toBeUndefined();
    await expect(refresh(tokens.refreshToken, 1)).rejects.toThrow(OAuthGrantError);
  });

  it('cleans up expired tokens and unfinished connections, not working ones', async () => {
    const tokens = await connect();
    await allow();
    await allow(later(7200));

    // The working connection and the newest one.
    expect(await db.select().from(schema.oauthGrants)).toHaveLength(2);
    await expect(refresh(tokens.refreshToken, 7200)).resolves.toBeDefined();
  });
});
