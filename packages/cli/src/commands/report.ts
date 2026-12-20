import { resolve } from 'node:path';
import { formatIssue, loadConfig } from '@peregrine/config';
import { buildMonthlyReport, previousMonth, renderMonthlyReport } from '@peregrine/db';
import {
  type CommandOutcome,
  type DatabaseDependencies,
  type DatabaseOptions,
  defaultDependencies,
  withDatabase,
} from './shared.js';

/** Prints a month's report, by default last month's, as the email would show it. */
export async function reportCommand(
  month: string | undefined,
  options: DatabaseOptions & { config?: string },
  env: Record<string, string | undefined> = process.env,
  deps: DatabaseDependencies = defaultDependencies,
): Promise<CommandOutcome> {
  const target = month ?? previousMonth(deps.now());
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(target)) {
    return { ok: false, output: `✗ "${target}" is not a month; use YYYY-MM, e.g. 2026-11.` };
  }
  const dir = options.config ?? env.CONFIG_DIR ?? '.';
  const { config, issues } = await loadConfig(resolve(dir));
  if (!config) {
    return {
      ok: false,
      output: [
        `✗ The configuration in ${dir} is invalid:`,
        ...issues.filter((i) => i.level === 'error').map(formatIssue),
      ].join('\n'),
    };
  }
  return withDatabase(options, env, deps, async (db) => {
    const report = await buildMonthlyReport(db, config, target);
    if (options.json) return { ok: true, output: JSON.stringify(report, null, 2) };
    const { subject, text } = renderMonthlyReport(report);
    return { ok: true, output: `${subject}\n\n${text}` };
  });
}
