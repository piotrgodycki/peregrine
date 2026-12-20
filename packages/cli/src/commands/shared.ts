import {
  AgentTokenError,
  AiAnalysisError,
  connect,
  type Executor,
  IncidentError,
  PersonTokenError,
} from '@peregrine/db';

export interface DatabaseOptions {
  databaseUrl?: string;
  json?: boolean;
}

export interface CommandOutcome {
  ok: boolean;
  output: string;
}

export interface DatabaseDependencies {
  openDatabase(url: string): { db: Executor; close: () => Promise<void> };
  now(): Date;
}

export const defaultDependencies: DatabaseDependencies = {
  openDatabase: connect,
  now: () => new Date(),
};

/** Opens the database from `--database-url` or `$DATABASE_URL`, runs a command and closes it. */
export async function withDatabase(
  options: DatabaseOptions,
  env: Record<string, string | undefined>,
  deps: DatabaseDependencies,
  run: (db: Executor) => Promise<CommandOutcome>,
): Promise<CommandOutcome> {
  const url = options.databaseUrl ?? env.DATABASE_URL;
  if (!url) return { ok: false, output: '✗ Pass --database-url or set DATABASE_URL.' };
  const connection = deps.openDatabase(url);
  try {
    return await run(connection.db);
  } catch (error) {
    if (
      error instanceof AgentTokenError ||
      error instanceof IncidentError ||
      error instanceof AiAnalysisError ||
      error instanceof PersonTokenError
    )
      return { ok: false, output: `✗ ${error.message}` };
    throw error;
  } finally {
    await connection.close();
  }
}

export function formatDate(date: Date | null): string {
  return date ? date.toISOString().replace(/\.\d{3}Z$/, 'Z') : '-';
}

/** Left-aligned columns separated by two spaces; the first row is the header. */
export function formatTable(rows: string[][]): string {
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

export interface OutboxListOptions {
  status?: string[];
  incident?: string;
  limit?: string;
}

/** Checks `--status`, `--incident` and `--limit` of a command that lists an outbox. */
export function parseOutboxFilter<S extends string>(
  options: OutboxListOptions,
  statuses: readonly S[],
): { ok: true; filter: { statuses?: S[]; incidentId?: number; limit: number } } | CommandOutcome {
  const requested = options.status?.flatMap((s) => s.split(',')).map((s) => s.trim());
  if (requested && !requested.every((s): s is S => (statuses as readonly string[]).includes(s))) {
    return { ok: false, output: `✗ --status takes ${statuses.join(', ')}.` };
  }
  const incidentId =
    options.incident === undefined ? undefined : Number(options.incident.replace(/^#/, ''));
  if (incidentId !== undefined && (!Number.isInteger(incidentId) || incidentId < 1)) {
    return { ok: false, output: '✗ --incident takes an incident number.' };
  }
  const limit = options.limit === undefined ? 50 : Number(options.limit);
  if (!Number.isInteger(limit) || limit < 1) {
    return { ok: false, output: '✗ --limit must be a positive whole number.' };
  }
  return {
    ok: true,
    filter: {
      ...(requested ? { statuses: requested } : {}),
      ...(incidentId ? { incidentId } : {}),
      limit,
    },
  };
}

/** What a person needs to know about an outbox entry's delivery. */
export function deliveryNote(entry: {
  status: string;
  attempts: number;
  nextAttemptAt: Date;
  lastError: string | null;
}): string {
  if (entry.status === 'pending' && entry.attempts > 0) {
    return `next try ${formatDate(entry.nextAttemptAt)}: ${entry.lastError ?? ''}`;
  }
  return entry.status === 'failed' ? (entry.lastError ?? '') : '';
}
