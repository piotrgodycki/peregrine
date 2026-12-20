import { aiUsageByMonth } from '@peregrine/db';
import {
  type CommandOutcome,
  type DatabaseDependencies,
  type DatabaseOptions,
  defaultDependencies,
  formatTable,
  withDatabase,
} from './shared.js';

/** AI analyses and their cost by month, to compare with `ai.budget` in peregrine.yaml. */
export async function aiUsageCommand(
  options: DatabaseOptions & { months?: string },
  env: Record<string, string | undefined> = process.env,
  deps: DatabaseDependencies = defaultDependencies,
): Promise<CommandOutcome> {
  const months = options.months === undefined ? 6 : Number(options.months);
  if (!Number.isInteger(months) || months < 1) {
    return { ok: false, output: '✗ --months must be a positive whole number.' };
  }
  return withDatabase(options, env, deps, async (db) => {
    const rows = await aiUsageByMonth(db, months);
    if (options.json) return { ok: true, output: JSON.stringify(rows, null, 2) };
    if (rows.length === 0) return { ok: true, output: 'No AI analyses yet.' };
    return {
      ok: true,
      output: formatTable([
        ['MONTH', 'ANALYSES', 'DONE', 'INPUT TOKENS', 'OUTPUT TOKENS', 'COST'],
        ...rows.map((r) => [
          r.month,
          String(r.analyses),
          String(r.done),
          String(r.inputTokens),
          String(r.outputTokens),
          `$${r.costUsd.toFixed(2)}`,
        ]),
      ]),
    };
  });
}
