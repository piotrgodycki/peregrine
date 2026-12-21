import { listConfigDeployments, listProjectSummaries } from '@peregrine/db';
import type { Metadata } from 'next';
import Link from 'next/link';
import { database } from '../lib/db';
import {
  describeOpenIncidents,
  formatTime,
  ownersByRole,
  SEVERITIES,
  shortCommit,
  timeAgo,
} from '../lib/format';
import { requireSession } from '../lib/session';

export const metadata: Metadata = { title: 'Projects' };

export default async function ProjectsPage() {
  await requireSession();
  const db = database();
  const [projects, [deployment]] = await Promise.all([
    listProjectSummaries(db),
    listConfigDeployments(db, { limit: 1 }),
  ]);

  return (
    <>
      <h1>Projects</h1>
      <p className="muted">
        {deployment ? (
          <>
            Configuration <Link href="/config">{shortCommit(deployment.commit)}</Link>, deployed{' '}
            {timeAgo(deployment.appliedAt)} ({formatTime(deployment.appliedAt)}).
          </>
        ) : (
          'No configuration has been deployed yet.'
        )}
      </p>
      <div className="cards">
        {projects.map((project) => {
          const worst = SEVERITIES.find((s) => (project.openIncidents[s] ?? 0) > 0);
          return (
            <article key={project.id} className={`card${worst ? ` alert-${worst}` : ''}`}>
              <h3>
                <Link href={`/projects/${project.id}`}>{project.name}</Link>
              </h3>
              <span className="mono muted">{project.id}</span>
              <dl className="facts">
                <dt>Open incidents</dt>
                <dd>{describeOpenIncidents(project.openIncidents)}</dd>
                <dt>Agents</dt>
                <dd>
                  {project.servers.reporting} of {project.servers.total} reporting
                  {project.servers.silent > 0 && `, ${project.servers.silent} silent`}
                  {project.servers.never > 0 && `, ${project.servers.never} never reported`}
                </dd>
                {ownersByRole(project.owners).map(([role, names]) => (
                  <div key={role} style={{ display: 'contents' }}>
                    <dt>{role}</dt>
                    <dd>{names.join(', ')}</dd>
                  </div>
                ))}
                <dt>Stack</dt>
                <dd>{project.stack.join(', ')}</dd>
              </dl>
            </article>
          );
        })}
      </div>
      {projects.length === 0 && (
        <p className="muted">No projects yet. Add one in the configuration repository.</p>
      )}
    </>
  );
}
