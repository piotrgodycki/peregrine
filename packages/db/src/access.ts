import { and, eq, isNull } from 'drizzle-orm';
import { union } from 'drizzle-orm/pg-core';
import type { Executor } from './database.js';
import { people, projectOwners, projects, projectViewers } from './schema.js';

/*
 * Which projects a person sees. The panel, the chat and Peregrine's MCP server all ask
 * here, on every request, so a change in the configuration applies as soon as it is
 * deployed. The CLI does not: it needs the database's own credentials.
 */

export interface ProjectAccess {
  /** The person sees every project, and what concerns no single project. */
  all: boolean;
  /** Ids of the projects the person sees, also when that is all of them. */
  projectIds: string[];
}

/** The projects of a person: every one with `access: all`, else those they own or view. */
export async function projectAccess(db: Executor, personId: string): Promise<ProjectAccess> {
  const [person] = await db
    .select({ access: people.access })
    .from(people)
    .where(and(eq(people.id, personId), isNull(people.archivedAt)));
  if (!person) return { all: false, projectIds: [] };

  if (person.access === 'all') {
    const rows = await db.select({ id: projects.id }).from(projects);
    return { all: true, projectIds: rows.map((r) => r.id).sort() };
  }
  const rows = await union(
    db
      .select({ id: projectOwners.projectId })
      .from(projectOwners)
      .where(eq(projectOwners.personId, personId)),
    db
      .select({ id: projectViewers.projectId })
      .from(projectViewers)
      .where(eq(projectViewers.personId, personId)),
  );
  return { all: false, projectIds: rows.map((r) => r.id).sort() };
}
