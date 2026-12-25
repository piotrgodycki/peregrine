import {
  getIncident,
  getJiraIssue,
  getLatestAnalysis,
  type IncidentRow,
  personNames,
  serverLoad,
} from '@peregrine/db';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { SeverityBadge, StatusBadge } from '../../../components/badges';
import { CopyButton } from '../../../components/copy-button';
import { Icon } from '../../../components/icons';
import { LoadChart } from '../../../components/load-chart';
import { Time } from '../../../components/time';
import { chatStatus } from '../../../lib/chat-api';
import { projectSummaries } from '../../../lib/data';
import { database } from '../../../lib/db';
import {
  affectedPackage,
  type AffectedPackage,
  capitalize,
  describeIncidentEvent,
  incidentFacts,
  measuredLoad,
} from '../../../lib/describe';
import { formatUsd, parseId, plural } from '../../../lib/format';
import { requireSession } from '../../../lib/session';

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

const LOAD_HOURS = 24;

/** Why an analysis has no result, by its status. */
const NO_RESULT: Record<string, string> = {
  pending: 'The analysis is queued or running.',
  budget: 'The analysis stopped at its cost limit.',
  refusal: 'The AI model declined to analyse this incident.',
  skipped: 'The analysis was skipped.',
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: `Incident ${(await params).id}` };
}

export default async function IncidentPage({ params }: Props) {
  const { personId } = await requireSession();
  const projects = await projectSummaries();
  const id = parseId((await params).id);
  if (id === undefined) notFound();
  const db = database();
  const found = await getIncident(db, id);
  const project = projects.find((p) => p.id === found?.incident.projectId);
  if (!found || !project) notFound();
  const { incident, timeline } = found;
  const [jira, ai, chat, people] = await Promise.all([
    getJiraIssue(db, id),
    getLatestAnalysis(db, id),
    chatStatus(),
    personNames(
      db,
      [incident.acknowledgedBy, incident.resolvedBy, ...timeline.map((e) => e.personId)].filter(
        (p) => p !== null,
      ),
    ),
  ]);
  const nameOf = (person: string | null) => (person ? (people.get(person) ?? person) : undefined);
  const affected = affectedPackage(incident.ruleType, incident.details);
  const facts = incidentFacts(incident.ruleType, incident.details);

  return (
    <>
      <header className="page-head">
        <nav className="crumbs" aria-label="Breadcrumb">
          <Link href="/incidents">Incidents</Link>
          <Link href={`/projects/${project.id}`}>{project.name}</Link>
          <span>#{incident.id}</span>
        </nav>
        <h1>{incident.title}</h1>
        <p className="badges">
          <SeverityBadge severity={incident.severity} />
          <StatusBadge status={incident.status} />
        </p>
      </header>

      <div className="with-aside">
        <div>
          {ai && <Analysis ai={ai} />}

          <section>
            <div className="section-head">
              <h2>What was found</h2>
            </div>
            {affected && <Affected affected={affected} />}
            {facts.length > 0 && (
              <dl className="panel facts">
                {facts.map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            )}
            <Measured incident={incident} />
            <details className="raw">
              <summary>Raw details</summary>
              <pre>{JSON.stringify(incident.details, null, 2)}</pre>
            </details>
          </section>

          <section>
            <div className="section-head">
              <h2>Timeline</h2>
            </div>
            <ol className="timeline panel">
              {timeline.map((event) => {
                const { title, note } = describeIncidentEvent(
                  event.type,
                  event.details,
                  nameOf(event.personId),
                );
                return (
                  <li key={event.id} className={toneOf(event.type)}>
                    <span className="timeline-what">
                      <strong>{title}</strong>
                      {note && <span className="sub">{note}</span>}
                    </span>
                    <Time at={event.occurredAt} />
                  </li>
                );
              })}
            </ol>
          </section>
        </div>

        <aside>
          <dl className="side-facts">
            {incident.acknowledgedBy && (
              <div>
                <dt>Looked into by</dt>
                <dd>{nameOf(incident.acknowledgedBy)}</dd>
              </div>
            )}
            {incident.serverId && (
              <div>
                <dt>Server</dt>
                <dd className="mono">{incident.serverId}</dd>
              </div>
            )}
            <div>
              <dt>Opened</dt>
              <dd>
                <Time at={incident.openedAt} />
              </dd>
            </div>
            <div>
              <dt>{incident.status === 'resolved' ? 'Resolved' : 'Last seen'}</dt>
              <dd>
                <Time at={incident.resolvedAt ?? incident.lastSeenAt} />
              </dd>
            </div>
            <div>
              <dt>Seen</dt>
              <dd>
                {plural(incident.occurrences, 'time')}
                {incident.reopenCount > 0 && `, came back ${plural(incident.reopenCount, 'time')}`}
              </dd>
            </div>
            {jira && (
              <div>
                <dt>Jira</dt>
                <dd>
                  {jira.issueKey}
                  {jira.fixReportedAt && (
                    <span className="sub">
                      Marked done <Time at={jira.fixReportedAt} relative />
                    </span>
                  )}
                </dd>
              </div>
            )}
            <div>
              <dt>Rule</dt>
              <dd className="mono">{incident.ruleId}</dd>
            </div>
          </dl>

          {chat.available && (
            <Link
              className="button secondary"
              href={{ pathname: '/chat', query: { incident: incident.id } }}
            >
              <Icon name="chat" />
              Ask about this incident
            </Link>
          )}
          {incident.status === 'open' && (
            <div className="command">
              <p>Looking into it? Tell the others from a terminal:</p>
              <code>{ackCommand(incident.id, personId)}</code>
              <CopyButton text={ackCommand(incident.id, personId)} />
            </div>
          )}
        </aside>
      </div>
    </>
  );
}

const ackCommand = (id: number, personId: string) =>
  `peregrine incidents ack ${id} --by ${personId}`;

function toneOf(type: string): string {
  if (type === 'resolved') return 'good';
  return ['opened', 'reopened', 'fix_not_confirmed'].includes(type) ? 'bad' : 'plain';
}

function Analysis({ ai }: { ai: NonNullable<Awaited<ReturnType<typeof getLatestAnalysis>>> }) {
  const { analysis, toolCalls } = ai;
  const result = analysis.status === 'done' ? (analysis.analysis as StoredAnalysis) : null;
  return (
    <section>
      <div className="section-head">
        <h2>AI analysis</h2>
        <p className="legend">AI can be wrong. Check before you act.</p>
      </div>
      {result ? (
        <div className="panel analysis">
          <p className="analysis-summary">{result.summary}</p>
          {result.priority && (
            <>
              <h3>Priority {result.priority}</h3>
              <p>{result.priorityReason}</p>
            </>
          )}
          <h3>Probable cause</h3>
          <p>{result.probableCause}</p>
          {result.confidence && (
            <p className="sub">{capitalize(result.confidence)} confidence in this cause</p>
          )}
          {(result.nextSteps ?? []).length > 0 && (
            <>
              <h3>Next steps</h3>
              <ol>
                {(result.nextSteps ?? []).map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
            </>
          )}
          <details className="raw">
            <summary>How this was made</summary>
            <p className="muted">
              {[
                analysis.model,
                `cost ${formatUsd(analysis.costUsd)}`,
                toolCalls.length > 0 &&
                  `tools: ${toolCalls.map((c) => `${c.tool}${c.ok ? '' : ' (failed)'}`).join(', ')}`,
              ]
                .filter(Boolean)
                .join('; ')}
            </p>
          </details>
        </div>
      ) : (
        <p className="empty">
          {NO_RESULT[analysis.status] ?? 'The analysis failed.'}
          {analysis.error && <span className="sub">{analysis.error}</span>}
        </p>
      )}
    </section>
  );
}

function Affected({ affected }: { affected: AffectedPackage }) {
  return (
    <div className="panel affected">
      <p>
        <strong className="mono">{affected.name}</strong>{' '}
        {affected.fixedVersions.length > 0 ? (
          <>
            is fixed in <strong className="mono">{affected.fixedVersions.join(', ')}</strong>
          </>
        ) : (
          'has no fixed version yet'
        )}
      </p>
      <ul>
        {affected.servers.map((server) => (
          <li key={server.serverId}>
            {server.serverId} runs{' '}
            <span className="version vulnerable mono">{server.versions.join(', ')}</span>
          </li>
        ))}
      </ul>
      <p className="muted">
        {affected.cve && `${affected.cve}, `}
        <a
          href={`https://osv.dev/vulnerability/${encodeURIComponent(affected.advisoryId)}`}
          rel="noreferrer"
          target="_blank"
        >
          {affected.advisoryId}
        </a>
        {affected.advisorySeverity && `, rated ${affected.advisorySeverity} by its advisory`}
      </p>
    </div>
  );
}

/** The measured load over the last day, for an open incident about CPU, memory or a disk. */
async function Measured({ incident }: { incident: IncidentRow }) {
  const measured = measuredLoad(incident.ruleType, incident.details);
  if (!measured || !incident.serverId || incident.status === 'resolved') return null;
  const now = new Date();
  const { intervalMinutes, servers } = await serverLoad(
    database(),
    { projectId: incident.projectId, serverId: incident.serverId, hours: LOAD_HOURS },
    now,
  );
  const points = servers[0]?.points ?? [];
  if (points.length === 0) return null;
  const { metric, threshold } = measured;
  const label = { cpuPercent: 'CPU', memoryPercent: 'Memory', diskPercent: 'Fullest disk' }[metric];
  return (
    <div className="panel">
      <LoadChart
        tall
        label={`${label} on ${incident.serverId}, last ${LOAD_HOURS} hours`}
        points={points.map((p) => ({ at: p.at, value: p[metric] }))}
        intervalMinutes={intervalMinutes}
        from={new Date(now.getTime() - LOAD_HOURS * 60 * 60_000)}
        to={now}
        threshold={threshold}
      />
    </div>
  );
}
