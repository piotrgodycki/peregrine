import { resolve } from 'node:path';
import { formatIssue, loadConfig } from '@peregrine/config';
import { connect, type Executor, formatPlan, planSync } from '@peregrine/db';

export interface PlanOptions {
  databaseUrl?: string;
  json?: boolean;
}

export interface PlanOutcome {
  ok: boolean;
  output: string;
}

export interface PlanDependencies {
  openDatabase(url: string): { db: Executor; close: () => Promise<void> };
}

const defaultDependencies: PlanDependencies = { openDatabase: connect };

/**
 * Shows what deploying a configuration would change in the database: projects,
 * servers and owners to add, change or archive. Changes nothing.
 */
export async function planCommand(
  dir: string,
  options: PlanOptions,
  env: Record<string, string | undefined> = process.env,
  deps: PlanDependencies = defaultDependencies,
): Promise<PlanOutcome> {
  const { config, issues } = await loadConfig(resolve(dir));
  if (!config) {
    const lines = issues.map(formatIssue);
    lines.push(
      '✗ The configuration is invalid; fix it before planning (see peregrine config validate).',
    );
    return { ok: false, output: lines.join('\n') };
  }

  const url = options.databaseUrl ?? env.DATABASE_URL;
  if (!url) {
    return { ok: false, output: '✗ Pass --database-url or set DATABASE_URL.' };
  }

  const connection = deps.openDatabase(url);
  const { db } = connection;
  try {
    const changes = await planSync(db, config);
    return {
      ok: true,
      output: options.json ? JSON.stringify({ changes }, null, 2) : formatPlan(changes),
    };
  } catch (error) {
    if (isMissingTable(error)) {
      return {
        ok: false,
        output:
          '✗ The database has no Peregrine tables yet. Start the Peregrine API once to create them.',
      };
    }
    throw error;
  } finally {
    await connection.close();
  }
}

/** PostgreSQL error 42P01: relation does not exist. */
function isMissingTable(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    if ((current as Error & { code?: string }).code === '42P01') return true;
    if (current.message.includes('does not exist')) return true;
  }
  return false;
}
