import { listIncidents, personNames } from '@peregrine/db';
import type { Metadata } from 'next';
import Link from 'next/link';
import { acknowledgedBy, IncidentTable } from '../../components/incident-table';
import { ProjectFilter } from '../../components/project-filter';
import { projectSummaries } from '../../lib/data';
import { database } from '../../lib/db';
import { parseStatuses } from '../../lib/format';
import { requireAccess } from '../../lib/session';

export const metadata: Metadata = { title: 'Incidents' };

const LIMIT = 200;
const VIEWS = [
  { status: 'unresolved', label: 'Unresolved' },
  { status: 'resolved', label: 'Resolved' },
  { status: 'all', label: 'All' },
] as const;

export default async function IncidentsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { projectIds } = await requireAccess();
  const query = await searchParams;
  const status = typeof query.status === 'string' ? query.status : 'unresolved';
  const project = typeof query.project === 'string' ? query.project : undefined;
  const db = database();
  const [incidents, projects] = await Promise.all([
    listIncidents(db, {
      projectIds,
      statuses: parseStatuses(status),
      ...(project ? { projectId: project } : {}),
      limit: LIMIT,
    }),
    projectSummaries(),
  ]);
  const people = await personNames(db, acknowledgedBy(incidents));
  const names = projects
    .map(({ id, name }) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return (
    <>
      <header className="page-head">
        <h1>Incidents</h1>
      </header>
      <div className="toolbar">
        <nav className="segments" aria-label="Status">
          {VIEWS.map((view) => (
            <Link
              key={view.status}
              href={{
                pathname: '/incidents',
                query: {
                  ...(view.status === 'unresolved' ? {} : { status: view.status }),
                  ...(project ? { project } : {}),
                },
              }}
              aria-current={view.status === status ? 'page' : undefined}
            >
              {view.label}
            </Link>
          ))}
        </nav>
        <ProjectFilter projects={names} project={project} status={status} />
      </div>
      {incidents.length > 0 ? (
        <IncidentTable
          incidents={incidents}
          projectNames={new Map(names.map((p) => [p.id, p.name]))}
          people={people}
        />
      ) : (
        <p className="empty">
          {status === 'unresolved' ? 'No open incidents.' : 'No incidents match.'}{' '}
          {project && <Link href="/incidents">Show every project</Link>}
        </p>
      )}
      {incidents.length === LIMIT && (
        <p className="muted">The {LIMIT} most severe. Choose a project to see the rest.</p>
      )}
    </>
  );
}
