import { createHash, randomBytes } from 'node:crypto';
import { and, asc, eq, gt, isNull, or, type SQL } from 'drizzle-orm';
import type { Executor } from './database.js';
import { agentTokens, projects, servers } from './schema.js';

/*
 * Agent tokens are bearer credentials of the form `pgr_<43 base64url characters>`
 * (256 random bits). The central service keeps only their SHA-256 hash: the token is
 * shown once, when it is created. A slow password hash is not needed, because the
 * tokens are random rather than chosen by people.
 */

const TOKEN_PATTERN = /^pgr_[A-Za-z0-9_-]{43}$/;
const PREFIX_LENGTH = 12;

export class AgentTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgentTokenError';
  }
}

export function generateAgentToken(): string {
  return `pgr_${randomBytes(32).toString('base64url')}`;
}

export function hashAgentToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** The visible start of a token, enough to recognise it in `peregrine agent token list`. */
export function agentTokenPrefix(token: string): string {
  return token.slice(0, PREFIX_LENGTH);
}

export function isAgentTokenFormat(value: string): boolean {
  return TOKEN_PATTERN.test(value);
}

export interface IssuedAgentToken {
  id: string;
  projectId: string;
  serverId: string;
  /** The token itself. It is not stored and cannot be shown again. */
  token: string;
  prefix: string;
}

export interface AgentTokenInfo {
  id: string;
  projectId: string;
  serverId: string;
  prefix: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  status: 'active' | 'expiring' | 'revoked';
}

async function requireActiveServer(db: Executor, projectId: string, serverId: string) {
  const [row] = await db
    .select({ serverArchivedAt: servers.archivedAt, projectArchivedAt: projects.archivedAt })
    .from(servers)
    .innerJoin(projects, eq(projects.id, servers.projectId))
    .where(and(eq(servers.projectId, projectId), eq(servers.id, serverId)));
  if (!row) {
    throw new AgentTokenError(
      `Server ${projectId}/${serverId} does not exist. Add it to projects/${projectId}/project.yaml and deploy the configuration first.`,
    );
  }
  if (row.projectArchivedAt || row.serverArchivedAt) {
    throw new AgentTokenError(
      `Server ${projectId}/${serverId} is archived because it was removed from the configuration.`,
    );
  }
}

async function insertToken(
  db: Executor,
  projectId: string,
  serverId: string,
): Promise<IssuedAgentToken> {
  const token = generateAgentToken();
  const prefix = agentTokenPrefix(token);
  const [row] = await db
    .insert(agentTokens)
    .values({ projectId, serverId, tokenHash: hashAgentToken(token), tokenPrefix: prefix })
    .returning({ id: agentTokens.id });
  if (!row) throw new Error('Inserting the agent token returned no row');
  return { id: row.id, projectId, serverId, token, prefix };
}

/** Tokens that still work at `now`: not revoked, or revoked with a grace period not yet over. */
function stillValid(now: Date): SQL {
  return or(isNull(agentTokens.revokedAt), gt(agentTokens.revokedAt, now)) as SQL;
}

/** Issues a new token for a server that exists in the deployed configuration. */
export async function createAgentToken(
  db: Executor,
  projectId: string,
  serverId: string,
): Promise<IssuedAgentToken> {
  return db.transaction(async (tx) => {
    await requireActiveServer(tx, projectId, serverId);
    return insertToken(tx, projectId, serverId);
  });
}

export interface RotateOptions {
  /** How long the server's current tokens keep working, so the agent can be updated. */
  graceSeconds: number;
  now?: Date;
}

/**
 * Issues a new token for a server and schedules its current tokens to stop working
 * after the grace period. A grace period of 0 revokes them at once.
 */
export async function rotateAgentToken(
  db: Executor,
  projectId: string,
  serverId: string,
  { graceSeconds, now = new Date() }: RotateOptions,
): Promise<IssuedAgentToken & { previousValidUntil: Date; previousCount: number }> {
  const until = new Date(now.getTime() + graceSeconds * 1000);
  return db.transaction(async (tx) => {
    await requireActiveServer(tx, projectId, serverId);
    // Tokens already expiring before `until` keep their earlier end.
    const previous = await tx
      .update(agentTokens)
      .set({ revokedAt: until })
      .where(
        and(
          eq(agentTokens.projectId, projectId),
          eq(agentTokens.serverId, serverId),
          or(isNull(agentTokens.revokedAt), gt(agentTokens.revokedAt, until)),
        ),
      )
      .returning({ id: agentTokens.id });
    const issued = await insertToken(tx, projectId, serverId);
    return { ...issued, previousValidUntil: until, previousCount: previous.length };
  });
}

/**
 * Revokes a token at once. Accepts the token id or its prefix (as shown by
 * `peregrine agent token list`); a prefix must match exactly one token.
 */
export async function revokeAgentToken(
  db: Executor,
  idOrPrefix: string,
  now: Date = new Date(),
): Promise<AgentTokenInfo> {
  const byId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idOrPrefix);
  const matches = await db
    .select({ id: agentTokens.id })
    .from(agentTokens)
    .where(byId ? eq(agentTokens.id, idOrPrefix) : eq(agentTokens.tokenPrefix, idOrPrefix));
  const [match] = matches;
  if (!match) throw new AgentTokenError(`No agent token matches ${idOrPrefix}.`);
  if (matches.length > 1) {
    throw new AgentTokenError(`${idOrPrefix} matches ${matches.length} tokens; use the token id.`);
  }
  await db
    .update(agentTokens)
    .set({ revokedAt: now })
    .where(and(eq(agentTokens.id, match.id), stillValid(now)));
  const [info] = await listAgentTokens(db, { id: match.id, now });
  if (!info) throw new Error('Revoked token disappeared');
  return info;
}

export interface ListOptions {
  projectId?: string;
  id?: string;
  now?: Date;
}

export async function listAgentTokens(
  db: Executor,
  { projectId, id, now = new Date() }: ListOptions = {},
): Promise<AgentTokenInfo[]> {
  const filters = [
    projectId ? eq(agentTokens.projectId, projectId) : undefined,
    id ? eq(agentTokens.id, id) : undefined,
  ].filter((f) => f !== undefined);
  const rows = await db
    .select({
      id: agentTokens.id,
      projectId: agentTokens.projectId,
      serverId: agentTokens.serverId,
      prefix: agentTokens.tokenPrefix,
      createdAt: agentTokens.createdAt,
      lastUsedAt: agentTokens.lastUsedAt,
      revokedAt: agentTokens.revokedAt,
    })
    .from(agentTokens)
    .where(filters.length > 0 ? and(...filters) : undefined)
    .orderBy(asc(agentTokens.projectId), asc(agentTokens.serverId), asc(agentTokens.createdAt));
  return rows.map((row) => ({
    ...row,
    status: !row.revokedAt ? 'active' : row.revokedAt > now ? 'expiring' : 'revoked',
  }));
}

export interface AuthenticatedAgent {
  tokenId: string;
  projectId: string;
  serverId: string;
  /** Hostname of the server in the configuration. */
  hostname: string;
}

export type VerifyResult =
  | { ok: true; agent: AuthenticatedAgent }
  | { ok: false; reason: 'malformed' | 'unknown' | 'revoked' | 'archived' };

/** Resolves a bearer token to the server it was issued for. */
export async function verifyAgentToken(
  db: Executor,
  token: string,
  now: Date = new Date(),
): Promise<VerifyResult> {
  if (!isAgentTokenFormat(token)) return { ok: false, reason: 'malformed' };
  const [row] = await db
    .select({
      tokenId: agentTokens.id,
      projectId: agentTokens.projectId,
      serverId: agentTokens.serverId,
      revokedAt: agentTokens.revokedAt,
      hostname: servers.hostname,
      serverArchivedAt: servers.archivedAt,
      projectArchivedAt: projects.archivedAt,
    })
    .from(agentTokens)
    .innerJoin(
      servers,
      and(eq(servers.projectId, agentTokens.projectId), eq(servers.id, agentTokens.serverId)),
    )
    .innerJoin(projects, eq(projects.id, agentTokens.projectId))
    .where(eq(agentTokens.tokenHash, hashAgentToken(token)));
  if (!row) return { ok: false, reason: 'unknown' };
  if (row.revokedAt && row.revokedAt <= now) return { ok: false, reason: 'revoked' };
  if (row.serverArchivedAt || row.projectArchivedAt) return { ok: false, reason: 'archived' };
  return {
    ok: true,
    agent: {
      tokenId: row.tokenId,
      projectId: row.projectId,
      serverId: row.serverId,
      hostname: row.hostname,
    },
  };
}
