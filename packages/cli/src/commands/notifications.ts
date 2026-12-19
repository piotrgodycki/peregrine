import { listNotifications, type NotificationStatus } from '@peregrine/db';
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

const STATUSES: readonly NotificationStatus[] = ['pending', 'sent', 'failed'];

export async function notificationsListCommand(
  options: DatabaseOptions & { status?: string[]; incident?: string; limit?: string },
  env: Env = process.env,
  deps: DatabaseDependencies = defaultDependencies,
): Promise<CommandOutcome> {
  const statuses = options.status?.flatMap((s) => s.split(',')).map((s) => s.trim());
  if (
    statuses &&
    !statuses.every((s): s is NotificationStatus => (STATUSES as readonly string[]).includes(s))
  ) {
    return { ok: false, output: `✗ --status takes ${STATUSES.join(', ')}.` };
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

  return withDatabase(options, env, deps, async (db) => {
    const rows = await listNotifications(db, {
      ...(statuses ? { statuses } : {}),
      ...(incidentId ? { incidentId } : {}),
      limit,
    });
    if (options.json) return { ok: true, output: JSON.stringify(rows, null, 2) };
    if (rows.length === 0) return { ok: true, output: 'No notifications.' };
    return {
      ok: true,
      output: formatTable([
        ['ID', 'INCIDENT', 'KIND', 'CHANNEL', 'TO', 'STATUS', 'TRIES', 'CREATED', 'NOTE'],
        ...rows.map((n) => [
          String(n.id),
          `#${n.incidentId}`,
          n.kind,
          n.channel,
          [...n.recipients, ...n.cc].join(', '),
          n.status,
          String(n.attempts),
          formatDate(n.createdAt),
          n.status === 'pending' && n.attempts > 0
            ? `next try ${formatDate(n.nextAttemptAt)}: ${n.lastError ?? ''}`
            : n.status === 'failed'
              ? (n.lastError ?? '')
              : '',
        ]),
      ]),
    };
  });
}
