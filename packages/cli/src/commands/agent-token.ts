import {
  AgentTokenError,
  type AgentTokenInfo,
  connect,
  createAgentToken,
  type Executor,
  listAgentTokens,
  revokeAgentToken,
  rotateAgentToken,
} from '@peregrine/db';

export interface DatabaseOptions {
  databaseUrl?: string;
  json?: boolean;
}

export interface CommandOutcome {
  ok: boolean;
  output: string;
}

export interface TokenDependencies {
  openDatabase(url: string): { db: Executor; close: () => Promise<void> };
  now(): Date;
}

const defaultDependencies: TokenDependencies = { openDatabase: connect, now: () => new Date() };

/** Parses `30s`, `15m`, `24h` or `7d` into seconds; `0` means no grace period. */
export function parseDuration(value: string): number | undefined {
  if (value === '0') return 0;
  const match = /^([1-9][0-9]*)(s|m|h|d)$/.exec(value);
  if (!match) return undefined;
  const unit = { s: 1, m: 60, h: 3600, d: 86_400 }[match[2] as 's' | 'm' | 'h' | 'd'];
  return Number(match[1]) * unit;
}

async function withDatabase(
  options: DatabaseOptions,
  env: Record<string, string | undefined>,
  deps: TokenDependencies,
  run: (db: Executor) => Promise<CommandOutcome>,
): Promise<CommandOutcome> {
  const url = options.databaseUrl ?? env.DATABASE_URL;
  if (!url) return { ok: false, output: '✗ Pass --database-url or set DATABASE_URL.' };
  const connection = deps.openDatabase(url);
  try {
    return await run(connection.db);
  } catch (error) {
    if (error instanceof AgentTokenError) return { ok: false, output: `✗ ${error.message}` };
    throw error;
  } finally {
    await connection.close();
  }
}

function showToken(token: string, projectId: string, serverId: string): string[] {
  return [
    `Agent token for ${projectId}/${serverId}:`,
    '',
    `  ${token}`,
    '',
    'Store it on the server now (PEREGRINE_TOKEN); it cannot be shown again.',
  ];
}

export async function tokenCreateCommand(
  projectId: string,
  serverId: string,
  options: DatabaseOptions,
  env: Record<string, string | undefined> = process.env,
  deps: TokenDependencies = defaultDependencies,
): Promise<CommandOutcome> {
  return withDatabase(options, env, deps, async (db) => {
    const issued = await createAgentToken(db, projectId, serverId);
    return {
      ok: true,
      output: options.json
        ? JSON.stringify(issued, null, 2)
        : showToken(issued.token, projectId, serverId).join('\n'),
    };
  });
}

export async function tokenRotateCommand(
  projectId: string,
  serverId: string,
  options: DatabaseOptions & { grace: string },
  env: Record<string, string | undefined> = process.env,
  deps: TokenDependencies = defaultDependencies,
): Promise<CommandOutcome> {
  const graceSeconds = parseDuration(options.grace);
  if (graceSeconds === undefined) {
    return { ok: false, output: `✗ --grace must be 0 or a duration like 30m, 24h or 7d.` };
  }
  return withDatabase(options, env, deps, async (db) => {
    const rotated = await rotateAgentToken(db, projectId, serverId, {
      graceSeconds,
      now: deps.now(),
    });
    if (options.json) return { ok: true, output: JSON.stringify(rotated, null, 2) };
    const previous =
      rotated.previousCount === 0
        ? 'The server had no other valid tokens.'
        : graceSeconds === 0
          ? `${rotated.previousCount} previous token(s) revoked.`
          : `${rotated.previousCount} previous token(s) keep working until ${rotated.previousValidUntil.toISOString()}.`;
    return {
      ok: true,
      output: [...showToken(rotated.token, projectId, serverId), previous].join('\n'),
    };
  });
}

function formatDate(date: Date | null): string {
  return date ? date.toISOString().replace(/\.\d{3}Z$/, 'Z') : '-';
}

function formatTable(tokens: AgentTokenInfo[]): string {
  if (tokens.length === 0) return 'No agent tokens.';
  const rows = [
    ['PREFIX', 'SERVER', 'STATUS', 'CREATED', 'LAST USED', 'VALID UNTIL'],
    ...tokens.map((t) => [
      t.prefix,
      `${t.projectId}/${t.serverId}`,
      t.status,
      formatDate(t.createdAt),
      formatDate(t.lastUsedAt),
      t.status === 'active' ? '-' : formatDate(t.revokedAt),
    ]),
  ];
  const widths = rows[0]?.map((_, i) => Math.max(...rows.map((r) => r[i]?.length ?? 0))) ?? [];
  return rows
    .map((row) =>
      row
        .map((cell, i) => cell.padEnd(widths[i] ?? 0))
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
}

export async function tokenListCommand(
  projectId: string | undefined,
  options: DatabaseOptions & { all?: boolean },
  env: Record<string, string | undefined> = process.env,
  deps: TokenDependencies = defaultDependencies,
): Promise<CommandOutcome> {
  return withDatabase(options, env, deps, async (db) => {
    const all = await listAgentTokens(db, { ...(projectId ? { projectId } : {}), now: deps.now() });
    const tokens = options.all ? all : all.filter((t) => t.status !== 'revoked');
    return {
      ok: true,
      output: options.json ? JSON.stringify(tokens, null, 2) : formatTable(tokens),
    };
  });
}

export async function tokenRevokeCommand(
  idOrPrefix: string,
  options: DatabaseOptions,
  env: Record<string, string | undefined> = process.env,
  deps: TokenDependencies = defaultDependencies,
): Promise<CommandOutcome> {
  return withDatabase(options, env, deps, async (db) => {
    const info = await revokeAgentToken(db, idOrPrefix, deps.now());
    return {
      ok: true,
      output: options.json
        ? JSON.stringify(info, null, 2)
        : `Revoked ${info.prefix} (${info.projectId}/${info.serverId}).`,
    };
  });
}
