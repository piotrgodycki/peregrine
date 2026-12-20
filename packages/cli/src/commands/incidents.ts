import {
  acknowledgeIncident,
  type AiAnalysisRow,
  type AiToolCallRow,
  getIncident,
  getLatestAnalysis,
  getJiraIssue,
  type IncidentEventRow,
  type IncidentRow,
  type IncidentStatus,
  type JiraIssueRow,
  listIncidents,
  requestAnalysis,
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
    const ai = await getLatestAnalysis(db, incidentId);
    if (options.json) {
      return {
        ok: true,
        output: JSON.stringify({ ...found, jira: jira ?? null, ai: ai ?? null }, null, 2),
      };
    }
    return { ok: true, output: describeIncident(found.incident, found.timeline, jira, ai) };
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

export async function incidentsAnalyzeCommand(
  id: string,
  options: DatabaseOptions,
  env: Env = process.env,
  deps: DatabaseDependencies = defaultDependencies,
): Promise<CommandOutcome> {
  const incidentId = parseId(id);
  if (incidentId === undefined) return { ok: false, output: '✗ The incident id is a number.' };
  return withDatabase(options, env, deps, async (db) => {
    await requestAnalysis(db, incidentId, deps.now());
    return {
      ok: true,
      output: [
        `✓ AI analysis of incident ${incidentId} queued.`,
        `  The API runs it within a minute; see it with: peregrine incidents show ${incidentId}`,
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
  ai?: { analysis: AiAnalysisRow; toolCalls: AiToolCallRow[] },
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
  lines.push('', 'Details:', ...detailLines(incident.details));
  if (ai) lines.push('', ...analysisLines(ai.analysis, ai.toolCalls));
  lines.push('', 'Timeline:');
  for (const event of timeline) {
    const who = event.personId ? ` by ${event.personId}` : '';
    const about = eventAbout(event.details as Record<string, unknown>);
    lines.push(
      `  ${formatDate(event.occurredAt)}  ${event.type}${who}${about ? `: ${about}` : ''}`,
    );
  }
  return lines.join('\n');
}

function eventAbout(details: Record<string, unknown>): string {
  const { note, issueKey, status, priority } = details;
  if (typeof note === 'string') return note;
  if (typeof issueKey === 'string') return issueKey;
  if (typeof status === 'string')
    return typeof priority === 'string' ? `${status}, ${priority}` : status;
  return '';
}

interface StoredAnalysis {
  summary?: string;
  probableCause?: string;
  priority?: string;
  priorityReason?: string;
  nextSteps?: string[];
  confidence?: string;
}

/** The newest AI analysis: what it found, or why it ended without a result. */
function analysisLines(analysis: AiAnalysisRow, toolCalls: AiToolCallRow[]): string[] {
  const cost = `$${analysis.costUsd.toFixed(4)}`;
  const about = [analysis.trigger, analysis.model, cost].filter(Boolean).join(', ');
  const result = analysis.analysis as StoredAnalysis | null;
  if (analysis.status !== 'done' || !result) {
    const why = analysis.error ? `: ${analysis.error}` : '';
    return [`AI analysis:  ${analysis.status}${why} (${about})`];
  }
  const lines = [
    `AI analysis (${about}):`,
    `  Priority:   ${result.priority ?? '?'}, ${result.priorityReason ?? ''}`.trimEnd(),
    `  Summary:    ${result.summary ?? ''}`,
    `  Cause:      ${result.probableCause ?? ''} (${result.confidence ?? '?'} confidence)`,
    '  Next steps:',
    ...(result.nextSteps ?? []).map((step, i) => `    ${i + 1}. ${step}`),
  ];
  if (toolCalls.length > 0) {
    lines.push(
      `  Tools:      ${toolCalls.map((c) => `${c.tool}${c.ok ? '' : ' (failed)'}`).join(', ')}`,
    );
  }
  return lines;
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
