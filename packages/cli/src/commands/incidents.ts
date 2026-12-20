import {
  acknowledgeIncident,
  getIncident,
  getJiraIssue,
  type IncidentEventRow,
  type IncidentRow,
  type IncidentStatus,
  type JiraIssueRow,
  listIncidents,
  resolveIncident,
} from '@peregrine/db';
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

const STATUSES: readonly IncidentStatus[] = ['open', 'acknowledged', 'resolved'];

export async function incidentsListCommand(
  projectId: string | undefined,
  options: DatabaseOptions & { status?: string[]; limit?: string },
  env: Env = process.env,
  deps: DatabaseDependencies = defaultDependencies,
): Promise<CommandOutcome> {
  const statuses = parseStatuses(options.status);
  if (!statuses) {
    return { ok: false, output: `✗ --status takes ${STATUSES.join(', ')} or all.` };
  }
  const limit = options.limit === undefined ? 50 : Number(options.limit);
  if (!Number.isInteger(limit) || limit < 1) {
    return { ok: false, output: '✗ --limit must be a positive whole number.' };
  }

  return withDatabase(options, env, deps, async (db) => {
    const rows = await listIncidents(db, {
      ...(projectId ? { projectId } : {}),
      statuses,
      limit,
    });
    if (options.json) return { ok: true, output: JSON.stringify(rows, null, 2) };
    if (rows.length === 0) return { ok: true, output: `No ${statuses.join(' or ')} incidents.` };
    return {
      ok: true,
      output: formatTable([
        ['ID', 'SEVERITY', 'STATUS', 'PROJECT', 'TITLE', 'SEEN', 'LAST SEEN'],
        ...rows.map((i) => [
          String(i.id),
          i.severity,
          i.status,
          i.projectId,
          i.title,
          `${i.occurrences}×`,
          formatDate(i.lastSeenAt),
        ]),
      ]),
    };
  });
}

export async function incidentsShowCommand(
  id: string,
  options: DatabaseOptions,
  env: Env = process.env,
  deps: DatabaseDependencies = defaultDependencies,
): Promise<CommandOutcome> {
  const incidentId = parseId(id);
  if (incidentId === undefined) return { ok: false, output: '✗ The incident id is a number.' };

  return withDatabase(options, env, deps, async (db) => {
    const found = await getIncident(db, incidentId);
    if (!found) return { ok: false, output: `✗ There is no incident ${incidentId}.` };
    const jira = await getJiraIssue(db, incidentId);
    if (options.json) {
      return { ok: true, output: JSON.stringify({ ...found, jira: jira ?? null }, null, 2) };
    }
    return { ok: true, output: describeIncident(found.incident, found.timeline, jira) };
  });
}

export async function incidentsAckCommand(
  id: string,
  options: DatabaseOptions & { by: string },
  env: Env = process.env,
  deps: DatabaseDependencies = defaultDependencies,
): Promise<CommandOutcome> {
  const incidentId = parseId(id);
  if (incidentId === undefined) return { ok: false, output: '✗ The incident id is a number.' };
  return withDatabase(options, env, deps, async (db) => {
    const incident = await acknowledgeIncident(db, incidentId, options.by, deps.now());
    return { ok: true, output: `✓ Incident ${incident.id} acknowledged by ${options.by}.` };
  });
}

export async function incidentsResolveCommand(
  id: string,
  options: DatabaseOptions & { by: string; note?: string },
  env: Env = process.env,
  deps: DatabaseDependencies = defaultDependencies,
): Promise<CommandOutcome> {
  const incidentId = parseId(id);
  if (incidentId === undefined) return { ok: false, output: '✗ The incident id is a number.' };
  return withDatabase(options, env, deps, async (db) => {
    const incident = await resolveIncident(db, incidentId, options.by, options.note, deps.now());
    return {
      ok: true,
      output: [
        `✓ Incident ${incident.id} resolved by ${options.by}.`,
        '  If its rule still sees the problem, the next evaluation reopens it.',
      ].join('\n'),
    };
  });
}

function parseStatuses(values: string[] | undefined): IncidentStatus[] | undefined {
  if (!values) return ['open', 'acknowledged'];
  const requested = values.flatMap((v) => v.split(',')).map((v) => v.trim().toLowerCase());
  if (requested.includes('all')) return [...STATUSES];
  return requested.every((v): v is IncidentStatus => (STATUSES as readonly string[]).includes(v))
    ? requested
    : undefined;
}

function parseId(value: string): number | undefined {
  const id = Number(value.replace(/^#/, ''));
  return Number.isInteger(id) && id > 0 ? id : undefined;
}

/** A page a person can read: what, where, since when, and what happened. */
export function describeIncident(
  incident: IncidentRow,
  timeline: IncidentEventRow[],
  jira?: JiraIssueRow,
): string {
  const lines = [
    `#${incident.id} ${incident.title}`,
    '',
    `Severity:     ${incident.severity}`,
    `Status:       ${incident.status}${statusDetail(incident)}`,
    `Project:      ${incident.projectId}${incident.serverId ? ` / ${incident.serverId}` : ''}`,
    `Rule:         ${incident.ruleId} (${incident.ruleType})`,
    `Opened:       ${formatDate(incident.openedAt)}`,
    `Last seen:    ${formatDate(incident.lastSeenAt)} (${incident.occurrences}× in total)`,
  ];
  if (incident.reopenCount > 0) lines.push(`Reopened:     ${incident.reopenCount}×`);
  if (jira) {
    const fix = jira.fixReportedAt
      ? ` (marked done ${formatDate(jira.fixReportedAt)}${jira.fixReportedBy ? ` by ${jira.fixReportedBy}` : ''}, waiting for a reading)`
      : '';
    lines.push(`Jira:         ${jira.issueKey}${fix}`);
  }
  lines.push('', 'Details:', ...detailLines(incident.details), '', 'Timeline:');
  for (const event of timeline) {
    const who = event.personId ? ` by ${event.personId}` : '';
    const { note, issueKey } = event.details as { note?: unknown; issueKey?: unknown };
    const about = typeof note === 'string' ? note : typeof issueKey === 'string' ? issueKey : '';
    lines.push(
      `  ${formatDate(event.occurredAt)}  ${event.type}${who}${about ? `: ${about}` : ''}`,
    );
  }
  return lines.join('\n');
}

function statusDetail(incident: IncidentRow): string {
  if (incident.status === 'acknowledged' && incident.acknowledgedBy) {
    return ` by ${incident.acknowledgedBy}`;
  }
  if (incident.status === 'resolved') {
    return incident.resolvedBy
      ? ` by ${incident.resolvedBy}`
      : ` (${incident.resolution ?? 'cleared'})`;
  }
  return '';
}

function detailLines(details: unknown): string[] {
  return Object.entries(details as Record<string, unknown>).map(
    ([key, value]) => `  ${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`,
  );
}
