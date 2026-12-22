import { createHash, randomBytes } from 'node:crypto';
import { and, eq, isNull, lte, notExists } from 'drizzle-orm';
import type { Executor } from './database.js';
import { findPersonByToken } from './person-tokens.js';
import { oauthGrants, oauthTokens, people, personTokens } from './schema.js';

/*
 * OAuth for the MCP server: a person signs in once with their person token, and the AI app
 * gets tokens of its own. The app never sees the person token. A connection has no end
 * date; it stops when the person token is revoked or the person is removed.
 *
 * Access tokens are short-lived and refresh tokens are replaced on every use. A refresh
 * token used again after its replacement was issued may be stolen, so it ends the connection.
 */

const CODE_SECONDS = 60;
const ACCESS_SECONDS = 60 * 60;
/** An app that lost the answer, or refreshed twice at once, may repeat a refresh this long. */
const REFRESH_RETRY_SECONDS = 60;
/** How long used refresh tokens are remembered to recognise their reuse. */
const USED_REFRESH_SECONDS = 30 * 24 * 60 * 60;

const PREFIX = { code: 'pgc_', access: 'pgo_', refresh: 'pgf_' } as const;
type TokenKind = keyof typeof PREFIX;

export interface OAuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
}

/** The code or refresh token is unknown, expired, already used or not this app's. */
export class OAuthGrantError extends Error {
  constructor() {
    super('The code or refresh token is not valid. Connect again.');
    this.name = 'OAuthGrantError';
  }
}

export interface NewAuthorization {
  personToken: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
}

/** A single-use code for an app the person allowed, or undefined when their token is not valid. */
export async function createAuthorizationCode(
  db: Executor,
  { personToken, ...client }: NewAuthorization,
  now: Date = new Date(),
): Promise<string | undefined> {
  const person = await findPersonByToken(db, personToken);
  if (!person) return undefined;
  await deleteExpired(db, now);
  return db.transaction(async (tx) => {
    const [grant] = await tx
      .insert(oauthGrants)
      .values({ ...client, personTokenId: person.tokenId, createdAt: now })
      .returning({ id: oauthGrants.id });
    if (!grant) throw new Error('Inserting the OAuth grant returned no row');
    return issue(tx, grant.id, 'code', after(now, CODE_SECONDS));
  });
}

export interface CodeExchange {
  code: string;
  clientId: string;
  redirectUri?: string | undefined;
  codeVerifier: string;
}

/** Exchanges a code for the first tokens. Using a code twice ends the connection. */
export async function exchangeAuthorizationCode(
  db: Executor,
  { code, clientId, redirectUri, codeVerifier }: CodeExchange,
  now: Date = new Date(),
): Promise<OAuthTokens> {
  const found = await findToken(db, 'code', code, now);
  const matches =
    found?.clientId === clientId &&
    (redirectUri === undefined || found.redirectUri === redirectUri) &&
    found.codeChallenge === sha256(codeVerifier, 'base64url');
  if (!matches) throw new OAuthGrantError();

  const tokens = await db.transaction(async (tx) => {
    const used = await tx
      .update(oauthTokens)
      .set({ usedAt: now })
      .where(and(eq(oauthTokens.id, found.id), isNull(oauthTokens.usedAt)))
      .returning({ id: oauthTokens.id });
    return used.length > 0 ? issueTokens(tx, found.grantId, now) : undefined;
  });
  if (tokens) return tokens;
  await endConnection(db, found.grantId);
  throw new OAuthGrantError();
}

/** Replaces a refresh token with new tokens. */
export async function refreshOAuthTokens(
  db: Executor,
  { refreshToken, clientId }: { refreshToken: string; clientId: string },
  now: Date = new Date(),
): Promise<OAuthTokens> {
  const found = await findToken(db, 'refresh', refreshToken, now);
  if (found?.clientId !== clientId) throw new OAuthGrantError();
  if (found.usedAt && after(found.usedAt, REFRESH_RETRY_SECONDS) < now) {
    await endConnection(db, found.grantId);
    throw new OAuthGrantError();
  }
  return db.transaction(async (tx) => {
    await tx
      .update(oauthTokens)
      .set({ usedAt: now, expiresAt: after(now, USED_REFRESH_SECONDS) })
      .where(and(eq(oauthTokens.id, found.id), isNull(oauthTokens.usedAt)));
    return issueTokens(tx, found.grantId, now);
  });
}

/** The person an access token acts for. Records the use on the person token behind it. */
export async function verifyOAuthAccessToken(
  db: Executor,
  token: string,
  now: Date = new Date(),
): Promise<{ personId: string; name: string } | undefined> {
  const found = await findToken(db, 'access', token, now);
  if (!found) return undefined;
  await db
    .update(personTokens)
    .set({ lastUsedAt: now })
    .where(eq(personTokens.id, found.personTokenId));
  return { personId: found.personId, name: found.name };
}

/** An unexpired token whose person token still works, with its connection. */
async function findToken(db: Executor, kind: TokenKind, token: string, now: Date) {
  if (!token.startsWith(PREFIX[kind])) return undefined;
  const [row] = await db
    .select({
      id: oauthTokens.id,
      expiresAt: oauthTokens.expiresAt,
      usedAt: oauthTokens.usedAt,
      grantId: oauthGrants.id,
      clientId: oauthGrants.clientId,
      redirectUri: oauthGrants.redirectUri,
      codeChallenge: oauthGrants.codeChallenge,
      personTokenId: personTokens.id,
      personId: people.id,
      name: people.name,
    })
    .from(oauthTokens)
    .innerJoin(oauthGrants, eq(oauthGrants.id, oauthTokens.grantId))
    .innerJoin(personTokens, eq(personTokens.id, oauthGrants.personTokenId))
    .innerJoin(people, eq(people.id, personTokens.personId))
    .where(
      and(
        eq(oauthTokens.kind, kind),
        eq(oauthTokens.tokenHash, sha256(token, 'hex')),
        isNull(personTokens.revokedAt),
        isNull(people.archivedAt),
      ),
    );
  if (!row || (row.expiresAt && row.expiresAt <= now)) return undefined;
  return row;
}

async function issueTokens(db: Executor, grantId: string, now: Date): Promise<OAuthTokens> {
  return {
    accessToken: await issue(db, grantId, 'access', after(now, ACCESS_SECONDS)),
    refreshToken: await issue(db, grantId, 'refresh', null),
    expiresInSeconds: ACCESS_SECONDS,
  };
}

async function issue(
  db: Executor,
  grantId: string,
  kind: TokenKind,
  expiresAt: Date | null,
): Promise<string> {
  const token = `${PREFIX[kind]}${randomBytes(32).toString('base64url')}`;
  await db
    .insert(oauthTokens)
    .values({ grantId, kind, tokenHash: sha256(token, 'hex'), expiresAt });
  return token;
}

async function endConnection(db: Executor, grantId: string): Promise<void> {
  await db.delete(oauthGrants).where(eq(oauthGrants.id, grantId));
}

/** Removes expired tokens, and connections that were allowed but never finished. */
async function deleteExpired(db: Executor, now: Date): Promise<void> {
  await db.delete(oauthTokens).where(lte(oauthTokens.expiresAt, now));
  await db
    .delete(oauthGrants)
    .where(
      notExists(
        db
          .select({ id: oauthTokens.id })
          .from(oauthTokens)
          .where(eq(oauthTokens.grantId, oauthGrants.id)),
      ),
    );
}

function sha256(value: string, encoding: 'hex' | 'base64url'): string {
  return createHash('sha256').update(value).digest(encoding);
}

function after(date: Date, seconds: number): Date {
  return new Date(date.getTime() + seconds * 1000);
}
