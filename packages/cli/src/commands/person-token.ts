import { createPersonToken, listPersonTokens, revokePersonToken } from '@peregrine/db';
import {
  type CommandOutcome,
  type DatabaseDependencies,
  type DatabaseOptions,
  defaultDependencies,
  formatDate,
  formatTable,
  withDatabase,
} from './shared.js';

type Env = Record<string, string | undefined>;

export async function personTokenCreateCommand(
  personId: string,
  options: DatabaseOptions,
  env: Env = process.env,
  deps: DatabaseDependencies = defaultDependencies,
): Promise<CommandOutcome> {
  return withDatabase(options, env, deps, async (db) => {
    const issued = await createPersonToken(db, personId);
    if (options.json) return { ok: true, output: JSON.stringify(issued, null, 2) };
    return {
      ok: true,
      output: [
        `Person token for ${personId}:`,
        '',
        `  ${issued.token}`,
        '',
        'Give it to them now; it cannot be shown again. They sign in with it to the web panel',
        'and when they connect an AI app such as Claude or ChatGPT. For `peregrine dev setup`',
        'they keep it in PEREGRINE_MCP_TOKEN, which .mcp.json refers to.',
      ].join('\n'),
    };
  });
}

export async function personTokenListCommand(
  personId: string | undefined,
  options: DatabaseOptions & { all?: boolean },
  env: Env = process.env,
  deps: DatabaseDependencies = defaultDependencies,
): Promise<CommandOutcome> {
  return withDatabase(options, env, deps, async (db) => {
    const rows = (await listPersonTokens(db, personId ? { personId } : {})).filter(
      (t) => options.all || !t.revokedAt,
    );
    if (options.json) return { ok: true, output: JSON.stringify(rows, null, 2) };
    if (rows.length === 0) return { ok: true, output: 'No person tokens.' };
    return {
      ok: true,
      output: formatTable([
        ['PREFIX', 'PERSON', 'CREATED', 'LAST USED', 'REVOKED'],
        ...rows.map((t) => [
          t.prefix,
          t.personId,
          formatDate(t.createdAt),
          formatDate(t.lastUsedAt),
          formatDate(t.revokedAt),
        ]),
      ]),
    };
  });
}

export async function personTokenRevokeCommand(
  idOrPrefix: string,
  options: DatabaseOptions,
  env: Env = process.env,
  deps: DatabaseDependencies = defaultDependencies,
): Promise<CommandOutcome> {
  return withDatabase(options, env, deps, async (db) => {
    const info = await revokePersonToken(db, idOrPrefix, deps.now());
    return {
      ok: true,
      output: options.json
        ? JSON.stringify(info, null, 2)
        : `✓ Token ${info.prefix} of ${info.personId} revoked.`,
    };
  });
}
