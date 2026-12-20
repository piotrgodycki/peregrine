import { listIncidents, listProjectSummaries } from '@peregrine/db';
import type { Metadata } from 'next';
import Link from 'next/link';
import { IncidentTable } from '../../components/incident-table';
import { database } from '../../lib/db';
import { parseStatuses } from '../../lib/format';
import { requireSession } from '../../lib/session';

export const metadata: Metadata = { title: 'Incidents' };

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
  await requireSession();
  const query = await searchParams;
  const status = typeof query.status === 'string' ? query.status : 'unresolved';
  const project = typeof query.project === 'string' ? query.project : undefined;
  const db = database();
  const [incidents, projects] = await Promise.all([
    listIncidents(db, {
      statuses: parseStatuses(status),
      ...(project ? { projectId: project } : {}),
      limit: 200,
    }),
    listProjectSummaries(db),
  ]);

  const href = (next: { status?: string; project?: string | undefined }) => {
    const params = new URLSearchParams();
    const s = next.status ?? status;
    if (s !== 'unresolved') params.set('status', s);
    const p = 'project' in next ? next.project : project;
    if (p) params.set('project', p);
    const search = params.toString();
    return search ? `/incidents?${search}` : '/incidents';
  };

  return (
    <>
      <h1>Incidents</h1>
      <nav className="filters" aria-label="Status">
        {VIEWS.map((view) => (
          <Link
            key={view.status}
            href={href({ status: view.status }) as '/incidents'}
            aria-current={view.status === status ? 'page' : undefined}
          >
            {view.label}
          </Link>
        ))}
      </nav>
      <nav className="filters" aria-label="Project">
        <Link
          href={href({ project: undefined }) as '/incidents'}
          aria-current={project ? undefined : 'page'}
        >
          All projects
        </Link>
        {projects.map((p) => (
          <Link
            key={p.id}
            href={href({ project: p.id }) as '/incidents'}
            aria-current={p.id === project ? 'page' : undefined}
          >
            {p.name}
          </Link>
        ))}
      </nav>
      {incidents.length > 0 ? (
        <IncidentTable incidents={incidents} />
      ) : (
        <p className="muted">No incidents match.</p>
      )}
    </>
  );
}
