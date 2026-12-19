import {
  findComponents,
  type EventRow,
  type InventoryRow,
  listEvents,
  listInventory,
  listServers,
} from '@peregrine/db';
import { durationSeconds } from '@peregrine/schema';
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

const json = (value: unknown) => JSON.stringify(value, null, 2);

export async function inventoryListCommand(
  projectId: string | undefined,
  options: DatabaseOptions & { server?: string; ecosystem?: string },
  env: Env = process.env,
  deps: DatabaseDependencies = defaultDependencies,
): Promise<CommandOutcome> {
  return withDatabase(options, env, deps, async (db) => {
    const rows = await listInventory(db, {
      ...(projectId ? { projectId } : {}),
      ...(options.server ? { serverId: options.server } : {}),
      ...(options.ecosystem ? { ecosystem: options.ecosystem } : {}),
    });
    if (options.json) return { ok: true, output: json(rows) };
    if (rows.length === 0) return { ok: true, output: 'No components in the inventory.' };
    return {
      ok: true,
      output: formatTable([
        ['SERVER', 'ECOSYSTEM', 'NAME', 'VERSION', 'LOCATION'],
        ...rows.map((r) => [serverName(r), r.ecosystem, r.name, r.version, r.location || '-']),
      ]),
    };
  });
}

export async function inventoryFindCommand(
  name: string,
  options: DatabaseOptions & { ecosystem?: string; below?: string; atLeast?: string },
  env: Env = process.env,
  deps: DatabaseDependencies = defaultDependencies,
): Promise<CommandOutcome> {
  return withDatabase(options, env, deps, async (db) => {
    const rows = await findComponents(db, {
      name,
      ...(options.ecosystem ? { ecosystem: options.ecosystem } : {}),
      ...(options.below ? { below: options.below } : {}),
      ...(options.atLeast ? { atLeast: options.atLeast } : {}),
    });
    if (options.json) return { ok: true, output: json(rows) };

    const range = [
      options.atLeast ? `at least ${options.atLeast}` : '',
      options.below ? `below ${options.below}` : '',
    ]
      .filter(Boolean)
      .join(' and ');
    const subject = `${name}${range ? ` ${range}` : ''}`;
    if (rows.length === 0) return { ok: true, output: `No server runs ${subject}.` };

    const serverCount = new Set(rows.map(serverName)).size;
    return {
      ok: true,
      output: [
        formatTable([
          ['SERVER', 'VERSION', 'ECOSYSTEM', 'LOCATION', 'LAST SEEN'],
          ...rows.map((r) => [
            serverName(r),
            r.version,
            r.ecosystem,
            r.location || '-',
            formatDate(r.lastSeenAt),
          ]),
        ]),
        '',
        `${serverCount} ${serverCount === 1 ? 'server runs' : 'servers run'} ${subject}.`,
      ].join('\n'),
    };
  });
}

export async function inventoryServersCommand(
  projectId: string | undefined,
  options: DatabaseOptions,
  env: Env = process.env,
  deps: DatabaseDependencies = defaultDependencies,
): Promise<CommandOutcome> {
  return withDatabase(options, env, deps, async (db) => {
    const servers = await listServers(db, projectId ? { projectId } : {});
    if (options.json) return { ok: true, output: json(servers) };
    if (servers.length === 0) return { ok: true, output: 'No servers in the configuration.' };
    return {
      ok: true,
      output: formatTable([
        ['SERVER', 'STATUS', 'LAST READING', 'AGENT', 'COMPONENTS'],
        ...servers.map((s) => [
          serverName(s),
          s.status,
          formatDate(s.lastReceivedAt),
          s.agent ?? '-',
          String(s.components),
        ]),
      ]),
    };
  });
}

export async function eventsCommand(
  projectId: string | undefined,
  options: DatabaseOptions & { server?: string; type?: string[]; since?: string; limit?: string },
  env: Env = process.env,
  deps: DatabaseDependencies = defaultDependencies,
): Promise<CommandOutcome> {
  let since: Date | undefined;
  if (options.since) {
    const seconds = parseSince(options.since);
    if (seconds === undefined) {
      return { ok: false, output: '✗ --since must be a duration like 30m, 24h or 7d.' };
    }
    since = new Date(deps.now().getTime() - seconds * 1000);
  }
  const limit = options.limit === undefined ? 50 : Number(options.limit);
  if (!Number.isInteger(limit) || limit < 1) {
    return { ok: false, output: '✗ --limit must be a positive whole number.' };
  }

  return withDatabase(options, env, deps, async (db) => {
    const rows = await listEvents(db, {
      ...(projectId ? { projectId } : {}),
      ...(options.server ? { serverId: options.server } : {}),
      ...(options.type ? { types: options.type.flatMap((t) => t.split(',')) } : {}),
      ...(since ? { since } : {}),
      limit,
    });
    if (options.json) return { ok: true, output: json(rows) };
    if (rows.length === 0) return { ok: true, output: 'No events.' };
    return {
      ok: true,
      output: formatTable([
        ['TIME', 'SERVER', 'EVENT', 'DETAILS'],
        ...rows.map((e) => [formatDate(e.occurredAt), serverName(e), e.type, describeEvent(e)]),
      ]),
    };
  });
}

/** One line a person can read; `--json` has the full details. */
export function describeEvent({ type, details }: Pick<EventRow, 'type' | 'details'>): string {
  const d = details as Record<string, unknown>;
  const text = (key: string) => {
    const value = d[key];
    return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  };
  switch (type) {
    case 'agent.first_reading':
      return `${text('components')} components, ${text('processes')} processes`;
    case 'agent.silent':
      return `no reading for ${formatDuration(d.silentForSeconds)} (threshold ${formatDuration(d.thresholdSeconds)})`;
    case 'agent.resumed':
      return `reporting again after ${formatDuration(d.silentForSeconds)} marked silent`;
    case 'component.added':
    case 'component.removed':
      return `${text('ecosystem')} ${text('name')} ${text('version')}`;
    case 'component.version_changed':
      return `${text('ecosystem')} ${text('name')} ${text('from')} → ${text('to')} (${text('direction')})`;
    case 'process.stopped':
      return `${text('process')} ${text('previousStatus')} → ${text('status')}`;
    case 'process.recovered':
      return `${text('process')} ${text('previousStatus')} → running`;
    case 'process.missing':
      return `${text('process')} no longer reported`;
    case 'process.restarted': {
      const restarts = d.restarts as { from: number; to: number } | undefined;
      return `${text('process')} restarted ${(restarts?.to ?? 0) - (restarts?.from ?? 0)} time(s)`;
    }
    case 'vulnerability.found':
      return `${text('name')} ${text('version')}: ${text('advisoryId')} (${text('severity')})`;
    case 'vulnerability.resolved': {
      const newVersion = text('newVersion');
      return `${text('name')} ${text('version')}: ${text('advisoryId')} ${text('resolution')}${newVersion ? ` to ${newVersion}` : ''}`;
    }
    default:
      return JSON.stringify(details);
  }
}

function serverName(row: Pick<InventoryRow, 'projectId' | 'serverId'>): string {
  return `${row.projectId}/${row.serverId}`;
}

/** `45s`, `15m`, `2h 5m`. */
export function formatDuration(seconds: unknown): string {
  const total = Math.round(Number(seconds));
  if (total < 60) return `${total}s`;
  const minutes = Math.round(total / 60);
  if (minutes < 60) return `${minutes}m`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)}h${rest ? ` ${rest}m` : ''}`;
}

function parseSince(value: string): number | undefined {
  try {
    return durationSeconds(value);
  } catch {
    return undefined;
  }
}
