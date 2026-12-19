import { AgentTokenError, connect, type Executor, IncidentError } from '@peregrine/db';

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
    if (error instanceof AgentTokenError || error instanceof IncidentError)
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
