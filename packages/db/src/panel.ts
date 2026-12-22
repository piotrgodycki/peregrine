import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { ProjectAccess } from './access.js';
import type { Executor } from './database.js';
import { configDeployments, incidents, people, projectOwners, projects } from './schema.js';
import { listServers, type ServerOverview } from './queries.js';
import type { Change } from './sync.js';

/*
 * Read-only views for the web panel. Every function here only selects, so the panel
 * can connect with a database role that has no write privileges.
 */

export interface ProjectOwner {
  role: string;
  personId: string;
  name: string;
}

export interface ProjectSummary {
  id: string;
  name: string;
  description: string | null;
  stack: string[];
  owners: ProjectOwner[];
  servers: { total: number; reporting: number; silent: number; never: number };
  /** Open and acknowledged incidents per severity. */
  openIncidents: Record<string, number>;
}

/** Projects in the deployed configuration with their owners, agent status and open incidents. */
export async function listProjectSummaries(
  db: Executor,
  filter: { projectId?: string; projectIds?: string[] } = {},
): Promise<ProjectSummary[]> {
  const projectRows = await db
    .select({
      id: projects.id,
      name: projects.name,
      description: projects.description,
      stack: projects.stack,
    })
    .from(projects)
    .where(
      and(
        isNull(projects.archivedAt),
        filter.projectId ? eq(projects.id, filter.projectId) : undefined,
        filter.projectIds ? inArray(projects.id, filter.projectIds) : undefined,
      ),
    )
    .orderBy(asc(projects.name), asc(projects.id));
  if (projectRows.length === 0) return [];
  const ids = projectRows.map((p) => p.id);

  const ownerRows = await db
    .select({
      projectId: projectOwners.projectId,
      role: projectOwners.role,
      personId: people.id,
      name: people.name,
    })
    .from(projectOwners)
    .innerJoin(people, eq(people.id, projectOwners.personId))
    .where(and(inArray(projectOwners.projectId, ids), isNull(people.archivedAt)))
    .orderBy(asc(projectOwners.role), asc(people.name));

  const incidentRows = await db
    .select({
      projectId: incidents.projectId,
      severity: incidents.severity,
      count: sql<number>`count(*)::int`,
    })
    .from(incidents)
    .where(
      and(inArray(incidents.projectId, ids), inArray(incidents.status, ['open', 'acknowledged'])),
    )
    .groupBy(incidents.projectId, incidents.severity);

  const serverRows = await listServers(db, filter);

  return projectRows.map((project) => ({
    ...project,
    owners: ownerRows
      .filter((o) => o.projectId === project.id)
      .map(({ role, personId, name }) => ({ role, personId, name })),
    servers: countServers(serverRows.filter((s) => s.projectId === project.id)),
    openIncidents: Object.fromEntries(
      incidentRows
        .filter((i) => i.projectId === project.id)
        .map((i) => [i.severity, i.count] as const),
    ),
  }));
}

function countServers(rows: ServerOverview[]): ProjectSummary['servers'] {
  return {
    total: rows.length,
    reporting: rows.filter((s) => s.status === 'reporting').length,
    silent: rows.filter((s) => s.status === 'silent').length,
    never: rows.filter((s) => s.status === 'never').length,
  };
}

export interface ConfigDeploymentRow {
  id: number;
  commit: string | null;
  appliedAt: Date;
  changeCount: number;
  changes: Change[];
}

/**
 * Configuration deployments, newest first. The first one is what runs now. With `access`
 * the changes are only those of the projects it covers; changes to people need access to
 * every project.
 */
export async function listConfigDeployments(
  db: Executor,
  { limit = 20, access }: { limit?: number; access?: ProjectAccess } = {},
): Promise<ConfigDeploymentRow[]> {
  const rows = await db
    .select()
    .from(configDeployments)
    .orderBy(desc(configDeployments.id))
    .limit(limit);
  return rows.map((row) => {
    const changes = row.changes as Change[];
    if (!access || access.all) return { ...row, changes };
    const visible = changes.filter(
      ({ entity, key }) =>
        entity !== 'person' && access.projectIds.includes(key.split('/')[0] ?? ''),
    );
    return { ...row, changes: visible, changeCount: visible.length };
  });
}
