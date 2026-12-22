import { getIncident, getJiraIssue, getLatestAnalysis } from '@peregrine/db';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { database } from '../../../lib/db';
import { formatTime, formatUsd, parseId, timeAgo } from '../../../lib/format';
import { requireAccess } from '../../../lib/session';

interface Props {
  params: Promise<{ id: string }>;
}

/** What the AI analysis stores when it finishes. */
interface StoredAnalysis {
  summary?: string;
  probableCause?: string;
  priority?: string;
  priorityReason?: string;
  nextSteps?: string[];
  confidence?: string;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: `Incident ${(await params).id}` };
}

export default async function IncidentPage({ params }: Props) {
  const { projectIds } = await requireAccess();
  const id = parseId((await params).id);
  if (id === undefined) notFound();
  const db = database();
  const found = await getIncident(db, id);
  if (!found || !projectIds.includes(found.incident.projectId)) notFound();
  const [jira, ai] = await Promise.all([getJiraIssue(db, id), getLatestAnalysis(db, id)]);
  const { incident, timeline } = found;
  const result = ai?.analysis.status === 'done' ? (ai.analysis.analysis as StoredAnalysis) : null;

  return (
    <>
      <p className="muted">
        <Link href={`/projects/${incident.projectId}`}>{incident.projectId}</Link>
        {incident.serverId && <> / {incident.serverId}</>}
      </p>
      <h1>
        #{incident.id} {incident.title}
      </h1>
      <dl className="facts">
        <dt>Severity</dt>
        <dd>
          <span className={`badge ${incident.severity}`}>{incident.severity}</span>
        </dd>
        <dt>Status</dt>
        <dd>
          <span className={`badge ${incident.status}`}>{incident.status}</span>
          {incident.acknowledgedBy && ` acknowledged by ${incident.acknowledgedBy}`}
          {incident.status === 'resolved' &&
            (incident.resolvedBy
              ? ` by ${incident.resolvedBy}`
              : ` (${incident.resolution ?? 'cleared'})`)}
        </dd>
        <dt>Rule</dt>
        <dd>
          <span className="mono">{incident.ruleId}</span> ({incident.ruleType})
        </dd>
        <dt>Opened</dt>
        <dd>{formatTime(incident.openedAt)}</dd>
        <dt>Last seen</dt>
        <dd>
          {timeAgo(incident.lastSeenAt)}, {incident.occurrences}× in total
          {incident.reopenCount > 0 && `, reopened ${incident.reopenCount}×`}
        </dd>
        {jira && (
          <>
            <dt>Jira</dt>
            <dd className="mono">
              {jira.issueKey}
              {jira.fixReportedAt && ` (marked done ${timeAgo(jira.fixReportedAt)})`}
            </dd>
          </>
        )}
      </dl>

      <h2>Details</h2>
      <pre>{JSON.stringify(incident.details, null, 2)}</pre>

      {ai && (
        <>
          <h2>AI analysis</h2>
          <p className="muted">
            {ai.analysis.trigger}
            {ai.analysis.model && `, ${ai.analysis.model}`}, {formatUsd(ai.analysis.costUsd)}
            {ai.toolCalls.length > 0 &&
              `, tools: ${ai.toolCalls.map((c) => `${c.tool}${c.ok ? '' : ' (failed)'}`).join(', ')}`}
          </p>
          {result ? (
            <div className="analysis">
              <p>
                <strong>Priority {result.priority ?? '?'}</strong>
                {result.priorityReason && `: ${result.priorityReason}`}
              </p>
              <p>{result.summary}</p>
              <p>
                <strong>Probable cause</strong> ({result.confidence ?? '?'} confidence):{' '}
                {result.probableCause}
              </p>
              <ol>
                {(result.nextSteps ?? []).map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
            </div>
          ) : (
            <p>
              {ai.analysis.status}
              {ai.analysis.error && `: ${ai.analysis.error}`}
            </p>
          )}
        </>
      )}

      <h2>Timeline</h2>
      <table>
        <tbody>
          {timeline.map((event) => (
            <tr key={event.id}>
              <td>{formatTime(event.occurredAt)}</td>
              <td>{event.type}</td>
              <td>{event.personId}</td>
              <td className="muted">{eventAbout(event.details)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function eventAbout(details: unknown): string {
  const { note, issueKey, status } = details as Record<string, unknown>;
  if (typeof note === 'string') return note;
  if (typeof issueKey === 'string') return issueKey;
  if (typeof status === 'string') return status;
  return '';
}
