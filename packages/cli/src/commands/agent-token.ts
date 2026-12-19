import {
  type AgentTokenInfo,
  createAgentToken,
  listAgentTokens,
  revokeAgentToken,
  rotateAgentToken,
} from '@peregrine/db';
import {
  type DatabaseDependencies,
  type DatabaseOptions,
  type CommandOutcome,
  defaultDependencies,
  formatDate,
  formatTable,
  withDatabase,
} from './shared.js';

/** Parses `30s`, `15m`, `24h` or `7d` into seconds; `0` means no grace period. */
export function parseDuration(value: string): number | undefined {
  if (value === '0') return 0;
  const match = /^([1-9][0-9]*)(s|m|h|d)$/.exec(value);
  if (!match) return undefined;
  const unit = { s: 1, m: 60, h: 3600, d: 86_400 }[match[2] as 's' | 'm' | 'h' | 'd'];
  return Number(match[1]) * unit;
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
  deps: DatabaseDependencies = defaultDependencies,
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
  deps: DatabaseDependencies = defaultDependencies,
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

function formatTokens(tokens: AgentTokenInfo[]): string {
  if (tokens.length === 0) return 'No agent tokens.';
  return formatTable([
    ['PREFIX', 'SERVER', 'STATUS', 'CREATED', 'LAST USED', 'VALID UNTIL'],
    ...tokens.map((t) => [
      t.prefix,
      `${t.projectId}/${t.serverId}`,
      t.status,
      formatDate(t.createdAt),
      formatDate(t.lastUsedAt),
      t.status === 'active' ? '-' : formatDate(t.revokedAt),
    ]),
  ]);
}

export async function tokenListCommand(
  projectId: string | undefined,
  options: DatabaseOptions & { all?: boolean },
  env: Record<string, string | undefined> = process.env,
  deps: DatabaseDependencies = defaultDependencies,
): Promise<CommandOutcome> {
  return withDatabase(options, env, deps, async (db) => {
    const all = await listAgentTokens(db, { ...(projectId ? { projectId } : {}), now: deps.now() });
    const tokens = options.all ? all : all.filter((t) => t.status !== 'revoked');
    return {
      ok: true,
      output: options.json ? JSON.stringify(tokens, null, 2) : formatTokens(tokens),
    };
  });
}

export async function tokenRevokeCommand(
  idOrPrefix: string,
  options: DatabaseOptions,
  env: Record<string, string | undefined> = process.env,
  deps: DatabaseDependencies = defaultDependencies,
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
