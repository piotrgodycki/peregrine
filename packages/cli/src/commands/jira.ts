import { type JiraActionStatus, listJiraActions } from '@peregrine/db';
import {
  type CommandOutcome,
  type DatabaseDependencies,
  type DatabaseOptions,
  defaultDependencies,
  deliveryNote,
  formatDate,
  formatTable,
  type OutboxListOptions,
  parseOutboxFilter,
  withDatabase,
} from './shared.js';

type Env = Record<string, string | undefined>;

const STATUSES: readonly JiraActionStatus[] = ['pending', 'done', 'failed'];

/** Jira calls in the outbox: issues to create, comments, reopens. */
export async function jiraListCommand(
  options: DatabaseOptions & OutboxListOptions,
  env: Env = process.env,
  deps: DatabaseDependencies = defaultDependencies,
): Promise<CommandOutcome> {
  const parsed = parseOutboxFilter(options, STATUSES);
  if (!('filter' in parsed)) return parsed;

  return withDatabase(options, env, deps, async (db) => {
    const rows = await listJiraActions(db, parsed.filter);
    if (options.json) return { ok: true, output: JSON.stringify(rows, null, 2) };
    if (rows.length === 0) return { ok: true, output: 'No Jira calls.' };
    return {
      ok: true,
      output: formatTable([
        ['ID', 'INCIDENT', 'ACTION', 'STATUS', 'TRIES', 'CREATED', 'NOTE'],
        ...rows.map((a) => [
          String(a.id),
          `#${a.incidentId}`,
          a.kind === 'create'
            ? `create in ${(a.payload as { projectKey: string }).projectKey}`
            : a.kind,
          a.status,
          String(a.attempts),
          formatDate(a.createdAt),
          deliveryNote(a),
        ]),
      ]),
    };
  });
}
