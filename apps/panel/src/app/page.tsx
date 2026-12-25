import {
  listConfigDeployments,
  listIncidents,
  personNames,
  projectHistory,
  type ProjectSummary,
} from '@peregrine/db';
import type { Metadata } from 'next';
import Link from 'next/link';
import { SeverityBadge } from '../components/badges';
import { HistoryStrip } from '../components/history-strip';
import { Icon } from '../components/icons';
import { acknowledgedBy, IncidentTable } from '../components/incident-table';
import { Time } from '../components/time';
import { projectSummaries } from '../lib/data';
import { database } from '../lib/db';
import { countOpen, ownersByRole, plural, SEVERITIES, shortCommit } from '../lib/format';
import { requireAccess } from '../lib/session';

export const metadata: Metadata = { title: 'Overview' };

const HISTORY_DAYS = 30;
const INCIDENTS_SHOWN = 6;

export default async function OverviewPage() {
  const { projectIds } = await requireAccess();
  const db = database();
  const [projects, incidents, history, [deployment]] = await Promise.all([
    projectSummaries(),
    listIncidents(db, { projectIds, limit: INCIDENTS_SHOWN }),
    projectHistory(db, { projectIds, days: HISTORY_DAYS }),
    listConfigDeployments(db, { limit: 1 }),
  ]);
  const people = await personNames(db, acknowledgedBy(incidents));
  const open = projects.reduce((sum, p) => sum + countOpen(p.openIncidents), 0);

  return (
    <>
      <header className="page-head">
        <h1>Overview</h1>
        <p className="lead">{summary(projects, open)}</p>
      </header>

      {projects.length === 0 ? (
        <p className="empty">
          No projects to show. The configuration repository says who sees a project: its owners and
          viewers, and people with access to all.
        </p>
      ) : (
        <>
          <section>
            <div className="section-head">
              <h2>Needs attention</h2>
              {open > incidents.length && <Link href="/incidents">All {open} open incidents</Link>}
            </div>
            {incidents.length > 0 ? (
              <IncidentTable
                incidents={incidents}
                projectNames={new Map(projects.map((p) => [p.id, p.name]))}
                people={people}
              />
            ) : (
              <p className="empty good">
                <Icon name="check" />
                No open incidents.
              </p>
            )}
          </section>

          <section>
            <div className="section-head">
              <h2>Projects</h2>
              <p className="legend">
                A bar is a day, as tall as its worst incident
                <span className="history sample" aria-hidden="true">
                  {['quiet', 'low', 'medium', 'high', 'critical'].map((s) => (
                    <span key={s} className="history-day">
                      <i className={s} />
                    </span>
                  ))}
                </span>
              </p>
            </div>
            <table className="projects">
              <thead>
                <tr>
                  <th>Project</th>
                  <th>Last {HISTORY_DAYS} days</th>
                  <th>Open incidents</th>
                  <th>Agents</th>
                  <th>Owners</th>
                </tr>
              </thead>
              <tbody>
                {projects.map((project) => (
                  <tr key={project.id}>
                    <td className="wide">
                      <Link href={`/projects/${project.id}`} className="row-link strong">
                        {project.name}
                      </Link>
                      <span className="sub">{project.stack.join(', ')}</span>
                    </td>
                    <td className="history-cell">
                      <HistoryStrip days={history.get(project.id) ?? []} />
                    </td>
                    <td data-label="Open incidents">
                      <OpenIncidents counts={project.openIncidents} />
                    </td>
                    <td data-label="Agents">
                      <Agents servers={project.servers} />
                    </td>
                    <td data-label="Owners">
                      {ownersByRole(project.owners).map(([role, names]) => (
                        <span key={role} className="owner">
                          {names.join(', ')} <span className="muted">{role}</span>
                        </span>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}

      <p className="footnote">
        {deployment ? (
          <>
            Configuration <Link href="/config">{shortCommit(deployment.commit)}</Link>, deployed{' '}
            <Time at={deployment.appliedAt} relative />
          </>
        ) : (
          'No configuration has been deployed yet.'
        )}
      </p>
    </>
  );
}

function summary(projects: ProjectSummary[], open: number): string {
  if (projects.length === 0) return '';
  const affected = projects.filter((p) => countOpen(p.openIncidents) > 0).length;
  const silent = projects.reduce((sum, p) => sum + p.servers.silent, 0);
  const incidents =
    open === 0
      ? `No open incidents in ${plural(projects.length, 'project')}`
      : `${plural(open, 'open incident')} in ${affected} of ${plural(projects.length, 'project')}`;
  return silent === 0
    ? `${incidents}.`
    : `${incidents}. ${plural(silent, 'agent has', 'agents have')} gone silent.`;
}

function OpenIncidents({ counts }: { counts: Record<string, number> }) {
  const present = SEVERITIES.filter((s) => (counts[s] ?? 0) > 0);
  if (present.length === 0) return <span className="muted">None</span>;
  return (
    <span className="badges">
      {present.map((s) => (
        <SeverityBadge key={s} severity={s} count={counts[s] ?? 0} />
      ))}
    </span>
  );
}

function Agents({ servers }: { servers: ProjectSummary['servers'] }) {
  return (
    <>
      {servers.reporting} of {servers.total} reporting
      {servers.silent > 0 && <span className="sub bad">{servers.silent} silent</span>}
      {servers.never > 0 && <span className="sub">{servers.never} not connected yet</span>}
    </>
  );
}
