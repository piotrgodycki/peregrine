import {
  type EventRow,
  type FindingRow,
  type IncidentRow,
  listEvents,
  listFindings,
  listIncidents,
  listInventory,
  listServers,
  personNames,
  projectHistory,
  type ProjectSummary,
  serverLoad,
  type ServerOverview,
} from '@peregrine/db';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { SeverityBadge, StatusBadge } from '../../../components/badges';
import { ComponentList } from '../../../components/component-list';
import { HistoryStrip } from '../../../components/history-strip';
import { Icon } from '../../../components/icons';
import { acknowledgedBy, IncidentTable } from '../../../components/incident-table';
import { LoadChart } from '../../../components/load-chart';
import { Time } from '../../../components/time';
import { compareServers, groupFindings } from '../../../lib/components';
import { projectSummaries } from '../../../lib/data';
import { database } from '../../../lib/db';
import { capitalize, describeServerEvent } from '../../../lib/describe';
import { countOpen, ownersByRole, plural } from '../../../lib/format';

interface Props {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const HISTORY_DAYS = 30;
const LOAD_HOURS = 24;
const EVENTS_SHOWN = 100;
const VIEWS = ['overview', 'vulnerabilities', 'components', 'activity'] as const;
type View = (typeof VIEWS)[number];

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const project = (await projectSummaries()).find((p) => p.id === id);
  return { title: project?.name ?? 'Not found' };
}

export default async function ProjectPage({ params, searchParams }: Props) {
  const { id } = await params;
  const project = (await projectSummaries()).find((p) => p.id === id);
  if (!project) notFound();
  const query = await searchParams;
  const view = VIEWS.find((v) => v === query.view) ?? 'overview';
  const db = database();
  const [servers, findings] = await Promise.all([
    listServers(db, { projectId: id }),
    listFindings(db, { projectId: id }),
  ]);
  const vulnerabilities = groupFindings(findings);
  const tallies: Partial<Record<View, number>> = { vulnerabilities: vulnerabilities.length };

  return (
    <>
      <header className="page-head">
        <h1>{project.name}</h1>
        {project.description && <p className="lead">{project.description}</p>}
        <dl className="meta">
          {ownersByRole(project.owners).map(([role, names]) => (
            <div key={role}>
              <dt>{capitalize(role)}</dt>
              <dd>{names.join(', ')}</dd>
            </div>
          ))}
          <div>
            <dt>Stack</dt>
            <dd>{project.stack.join(', ')}</dd>
          </div>
        </dl>
      </header>

      <nav className="tabs" aria-label="Project">
        {VIEWS.map((v) => (
          <Link
            key={v}
            href={{ pathname: `/projects/${id}`, query: v === 'overview' ? {} : { view: v } }}
            aria-current={v === view ? 'page' : undefined}
          >
            {capitalize(v)}
            {(tallies[v] ?? 0) > 0 && <span className="tally">{tallies[v]}</span>}
          </Link>
        ))}
      </nav>

      {view === 'overview' && <Overview project={project} servers={servers} />}
      {view === 'vulnerabilities' && <Vulnerabilities groups={vulnerabilities} />}
      {view === 'components' && <Components projectId={id} findings={findings} />}
      {view === 'activity' && <Activity projectId={id} />}
    </>
  );
}

async function Overview({
  project,
  servers,
}: {
  project: ProjectSummary;
  servers: ServerOverview[];
}) {
  const db = database();
  const { id } = project;
  const now = new Date();
  const [incidents, history, load] = await Promise.all([
    listIncidents(db, { projectId: id }),
    projectHistory(db, { projectIds: [id], days: HISTORY_DAYS }, now),
    serverLoad(db, { projectId: id, hours: LOAD_HOURS }, now),
  ]);
  const people = await personNames(db, acknowledgedBy(incidents));

  return (
    <>
      <section>
        <div className="section-head">
          <h2>Last {HISTORY_DAYS} days</h2>
          <Link href={{ pathname: '/incidents', query: { project: id, status: 'resolved' } }}>
            Resolved incidents
          </Link>
        </div>
        <div className="panel history-large">
          <HistoryStrip days={history.get(id) ?? []} />
          <div className="history-ends">
            <span>{HISTORY_DAYS} days ago</span>
            <span>Today</span>
          </div>
        </div>
      </section>

      <section>
        <div className="section-head">
          <h2>Open incidents</h2>
        </div>
        <OpenIncidents
          incidents={incidents}
          people={people}
          total={countOpen(project.openIncidents)}
        />
      </section>

      <section>
        <div className="section-head">
          <h2>Servers</h2>
          <p className="legend">Load over the last {LOAD_HOURS} hours</p>
        </div>
        <ul className="servers">
          {[...servers].sort(byAgentStatus).map((server) => {
            const points = load.servers.find((s) => s.serverId === server.serverId)?.points ?? [];
            const chart = (label: string, key: 'cpuPercent' | 'memoryPercent' | 'diskPercent') => (
              <LoadChart
                label={label}
                points={points.map((p) => ({ at: p.at, value: p[key] }))}
                intervalMinutes={load.intervalMinutes}
                from={new Date(now.getTime() - LOAD_HOURS * 60 * 60_000)}
                to={now}
              />
            );
            return (
              <li key={server.serverId} className="server">
                <div>
                  <h3>{server.serverId}</h3>
                  <span className="mono host">{server.hostname}</span>
                  <span className="server-state">
                    <StatusBadge status={server.status} />
                    {server.environment !== 'production' && (
                      <span className="tag">{server.environment}</span>
                    )}
                  </span>
                  {server.lastReceivedAt && (
                    <span className="sub">
                      Last reading <Time at={server.lastReceivedAt} relative />
                    </span>
                  )}
                </div>
                {server.status === 'never' ? (
                  <p className="server-hint muted">
                    No agent has reported from this server. Create a token for it with{' '}
                    <code>
                      peregrine agent token create {id} {server.serverId}
                    </code>
                  </p>
                ) : (
                  <div className="server-load">
                    {chart('CPU', 'cpuPercent')}
                    {chart('Memory', 'memoryPercent')}
                    {chart('Disk', 'diskPercent')}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {servers.length === 0 && <p className="empty">This project has no servers.</p>}
      </section>
    </>
  );
}

/** Silent agents first, servers without an agent last. */
function byAgentStatus(a: ServerOverview, b: ServerOverview): number {
  const order = ['silent', 'reporting', 'never'];
  return order.indexOf(a.status) - order.indexOf(b.status);
}

function OpenIncidents({
  incidents,
  people,
  total,
}: {
  incidents: IncidentRow[];
  people: Map<string, string>;
  total: number;
}) {
  if (incidents.length === 0) {
    return (
      <p className="empty good">
        <Icon name="check" />
        No open incidents.
      </p>
    );
  }
  return (
    <>
      <IncidentTable incidents={incidents} people={people} />
      {total > incidents.length && (
        <p className="muted">
          The {incidents.length} most severe of {total}.
        </p>
      )}
    </>
  );
}

function Vulnerabilities({ groups }: { groups: ReturnType<typeof groupFindings> }) {
  if (groups.length === 0) {
    return (
      <p className="empty good">
        <Icon name="check" />
        No known vulnerabilities in what the servers run.
      </p>
    );
  }
  return (
    <table className="vulnerabilities">
      <thead>
        <tr>
          <th>Severity</th>
          <th>Vulnerability</th>
          <th>Runs</th>
          <th>Fixed in</th>
        </tr>
      </thead>
      <tbody>
        {groups.map((group) => (
          <tr key={group.key}>
            <td>
              <SeverityBadge severity={group.severity} />
            </td>
            <td className="wide">
              <a href={group.url} rel="noreferrer" target="_blank" className="row-link">
                {group.summary || group.advisoryId}
                <Icon name="external" />
              </a>
              <span className="sub">
                {group.cve && <span>{group.cve}</span>}
                <span>{group.advisoryId}</span>
              </span>
            </td>
            <td data-label="Runs">
              {group.servers.map((s) => (
                <span key={`${s.serverId}/${s.version}`} className="owner">
                  <span className="mono">
                    {group.name} {s.version}
                  </span>{' '}
                  <span className="muted">on {s.serverId}</span>
                </span>
              ))}
            </td>
            <td data-label="Fixed in" className="mono">
              {group.fixedVersions.join(', ') || <span className="muted">No fix yet</span>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

async function Components({ projectId, findings }: { projectId: string; findings: FindingRow[] }) {
  const inventory = await listInventory(database(), { projectId });
  if (inventory.length === 0) {
    return <p className="empty">No components yet. They appear with an agent’s first reading.</p>;
  }
  return (
    <ComponentList
      rows={compareServers(inventory, findings)}
      servers={[...new Set(inventory.map((row) => row.serverId))]}
    />
  );
}

async function Activity({ projectId }: { projectId: string }) {
  const events = await listEvents(database(), { projectId, limit: EVENTS_SHOWN });
  if (events.length === 0) {
    return <p className="empty">Nothing has changed on the servers yet.</p>;
  }
  return (
    <>
      <ol className="timeline panel">
        {events.map((event) => (
          <ServerEvent key={event.id} event={event} />
        ))}
      </ol>
      {events.length === EVENTS_SHOWN && (
        <p className="muted">The newest {plural(EVENTS_SHOWN, 'change')}.</p>
      )}
    </>
  );
}

function ServerEvent({ event }: { event: EventRow }) {
  const { title, about, tone } = describeServerEvent(event.type, event.details);
  return (
    <li className={tone}>
      <span className="timeline-what">
        <strong>{title}</strong> {about}
        <span className="sub">{event.serverId}</span>
      </span>
      <Time at={event.occurredAt} />
    </li>
  );
}
