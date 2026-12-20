import { createHash, randomBytes } from 'node:crypto';
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { Executor } from './database.js';
import { people, personTokens } from './schema.js';

/*
 * Person tokens are bearer credentials of the form `pgp_<43 base64url characters>`
 * (256 random bits) for Peregrine's MCP server. Only their SHA-256 hash is kept, and a
 * token is shown once, when it is created. A token stops working when it is revoked or
 * when its person is removed from people.yaml.
 */

const TOKEN_PATTERN = /^pgp_[A-Za-z0-9_-]{43}$/;
const PREFIX_LENGTH = 12;

export class PersonTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PersonTokenError';
  }
}

function hash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export interface IssuedPersonToken {
  id: string;
  personId: string;
  /** The token itself. It is not stored and cannot be shown again. */
  token: string;
  prefix: string;
}

export interface PersonTokenInfo {
  id: string;
  personId: string;
  prefix: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
}

/** Issues a token for a person in the deployed configuration. */
export async function createPersonToken(
  db: Executor,
  personId: string,
): Promise<IssuedPersonToken> {
  const [person] = await db
    .select({ archivedAt: people.archivedAt })
    .from(people)
    .where(eq(people.id, personId));
  if (!person || person.archivedAt) {
    throw new PersonTokenError(
      `"${personId}" is not a person in the deployed configuration; add them to people.yaml first.`,
    );
  }
  const token = `pgp_${randomBytes(32).toString('base64url')}`;
  const prefix = token.slice(0, PREFIX_LENGTH);
  const [row] = await db
    .insert(personTokens)
    .values({ personId, tokenHash: hash(token), tokenPrefix: prefix })
    .returning({ id: personTokens.id });
  if (!row) throw new Error('Inserting the person token returned no row');
  return { id: row.id, personId, token, prefix };
}

/**
 * The person a token belongs to, or undefined when it is unknown, revoked or their person
 * was removed. Only reads, so read-only consumers such as the web panel can use it.
 */
export async function findPersonByToken(
  db: Executor,
  token: string,
): Promise<{ tokenId: string; personId: string; name: string } | undefined> {
  if (!TOKEN_PATTERN.test(token)) return undefined;
  const [row] = await db
    .select({ tokenId: personTokens.id, personId: people.id, name: people.name })
    .from(personTokens)
    .innerJoin(people, eq(people.id, personTokens.personId))
    .where(
      and(
        eq(personTokens.tokenHash, hash(token)),
        isNull(personTokens.revokedAt),
        isNull(people.archivedAt),
      ),
    );
  return row;
}

/** Like findPersonByToken, and records when the token was last used. */
export async function verifyPersonToken(
  db: Executor,
  token: string,
  now: Date = new Date(),
): Promise<{ personId: string; name: string } | undefined> {
  const found = await findPersonByToken(db, token);
  if (!found) return undefined;
  await db.update(personTokens).set({ lastUsedAt: now }).where(eq(personTokens.id, found.tokenId));
  return { personId: found.personId, name: found.name };
}

/** Revokes a token at once, by id or by the prefix `peregrine person token list` shows. */
export async function revokePersonToken(
  db: Executor,
  idOrPrefix: string,
  now: Date = new Date(),
): Promise<PersonTokenInfo> {
  const byId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idOrPrefix);
  const matches = await db
    .select({ id: personTokens.id })
    .from(personTokens)
    .where(byId ? eq(personTokens.id, idOrPrefix) : eq(personTokens.tokenPrefix, idOrPrefix));
  const [match] = matches;
  if (!match) throw new PersonTokenError(`No person token matches ${idOrPrefix}.`);
  if (matches.length > 1) {
    throw new PersonTokenError(`${idOrPrefix} matches ${matches.length} tokens; use the token id.`);
  }
  await db
    .update(personTokens)
    .set({ revokedAt: now })
    .where(and(eq(personTokens.id, match.id), isNull(personTokens.revokedAt)));
  const [info] = await listPersonTokens(db, { id: match.id });
  if (!info) throw new Error('Revoked token disappeared');
  return info;
}

export async function listPersonTokens(
  db: Executor,
  { personId, id }: { personId?: string; id?: string } = {},
): Promise<PersonTokenInfo[]> {
  return db
    .select({
      id: personTokens.id,
      personId: personTokens.personId,
      prefix: personTokens.tokenPrefix,
      createdAt: personTokens.createdAt,
      lastUsedAt: personTokens.lastUsedAt,
      revokedAt: personTokens.revokedAt,
    })
    .from(personTokens)
    .where(
      and(
        personId ? eq(personTokens.personId, personId) : undefined,
        id ? eq(personTokens.id, id) : undefined,
      ),
    )
    .orderBy(asc(personTokens.personId), asc(personTokens.createdAt));
}
