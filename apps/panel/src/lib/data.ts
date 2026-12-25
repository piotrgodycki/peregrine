import { listProjectSummaries, type ProjectSummary } from '@peregrine/db';
import { cache } from 'react';
import { database } from './db';
import { requireAccess } from './session';

/** The signed-in person's projects, those in the worst state first. Read once per request. */
export const projectSummaries = cache(async (): Promise<ProjectSummary[]> => {
  const { projectIds } = await requireAccess();
  const projects = await listProjectSummaries(database(), { projectIds });
  return projects.sort(byUrgency);
});

function byUrgency(a: ProjectSummary, b: ProjectSummary): number {
  for (const severity of ['critical', 'high', 'medium', 'low']) {
    const more = (b.openIncidents[severity] ?? 0) - (a.openIncidents[severity] ?? 0);
    if (more !== 0) return more;
  }
  return b.servers.silent - a.servers.silent || a.name.localeCompare(b.name);
}
