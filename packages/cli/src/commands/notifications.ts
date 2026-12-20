import { listNotifications, type NotificationStatus } from '@peregrine/db';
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

const STATUSES: readonly NotificationStatus[] = ['pending', 'sent', 'failed'];

export async function notificationsListCommand(
  options: DatabaseOptions & OutboxListOptions,
  env: Env = process.env,
  deps: DatabaseDependencies = defaultDependencies,
): Promise<CommandOutcome> {
  const parsed = parseOutboxFilter(options, STATUSES);
  if (!('filter' in parsed)) return parsed;

  return withDatabase(options, env, deps, async (db) => {
    const rows = await listNotifications(db, parsed.filter);
    if (options.json) return { ok: true, output: JSON.stringify(rows, null, 2) };
    if (rows.length === 0) return { ok: true, output: 'No notifications.' };
    return {
      ok: true,
      output: formatTable([
        ['ID', 'INCIDENT', 'KIND', 'CHANNEL', 'TO', 'STATUS', 'TRIES', 'CREATED', 'NOTE'],
        ...rows.map((n) => [
          String(n.id),
          n.incidentId === null ? `report ${n.reportMonth ?? ''}` : `#${n.incidentId}`,
          n.kind,
          n.channel,
          [...n.recipients, ...n.cc].join(', '),
          n.status,
          String(n.attempts),
          formatDate(n.createdAt),
          deliveryNote(n),
        ]),
      ]),
    };
  });
}
