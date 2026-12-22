import type { LoadedConfig } from '@peregrine/config';
import { and, eq, sql } from 'drizzle-orm';
import type { Executor } from './database.js';
import {
  configDeployments,
  hostedPlatforms,
  people,
  projectOwners,
  projects,
  projectViewers,
  servers,
} from './schema.js';

export type Entity = 'person' | 'project' | 'server' | 'hosted' | 'owner' | 'viewer';
export type Action = 'create' | 'update' | 'restore' | 'archive' | 'add' | 'remove';

export interface FieldChange {
  field: string;
  from: unknown;
  to: unknown;
}

/** One difference between the configuration and the database. */
export interface Change {
  action: Action;
  entity: Entity;
  /** `anna`, `shop`, `shop/web-1`, `shop/vercel/prj_1`, `shop/frontend/anna` (owner), `shop/anna` (viewer). */
  key: string;
  fields?: FieldChange[];
}

type Fields = Record<string, string | string[] | null>;

interface Row {
  fields: Fields;
  archived: boolean;
}

interface State {
  person: Map<string, Fields>;
  project: Map<string, Fields>;
  server: Map<string, Fields>;
  hosted: Map<string, Fields>;
  owner: Set<string>;
  viewer: Set<string>;
}

/** The state the configuration asks for, keyed the same way as the database rows. */
function desiredState(config: LoadedConfig): State {
  const state: State = {
    person: new Map(),
    project: new Map(),
    server: new Map(),
    hosted: new Map(),
    owner: new Set(),
    viewer: new Set(),
  };
  for (const person of config.people.people) {
    state.person.set(person.id, {
      name: person.name,
      email: person.email,
      jiraAccountId: person.jira?.accountId ?? null,
      teamsUpn: person.teams?.upn ?? null,
      access: person.access,
    });
  }
  for (const { id, project } of config.projects) {
    state.project.set(id, {
      name: project.name,
      description: project.description ?? null,
      stack: project.stack,
    });
    for (const server of project.servers) {
      state.server.set(`${id}/${server.id}`, {
        hostname: server.hostname,
        environment: server.environment,
      });
    }
    for (const hosted of project.hosted) {
      state.hosted.set(`${id}/${hosted.provider}/${hosted.id}`, {});
    }
    for (const [role, owners] of Object.entries(project.owners)) {
      for (const personId of owners) state.owner.add(`${id}/${role}/${personId}`);
    }
    for (const personId of project.viewers) state.viewer.add(`${id}/${personId}`);
  }
  return state;
}

async function currentState(db: Executor) {
  const toRow = (fields: Fields, archivedAt: Date | null): Row => ({
    fields,
    archived: archivedAt !== null,
  });

  // Sequential on purpose: inside a transaction all queries share one connection.
  const personRows = await db.select().from(people);
  const projectRows = await db.select().from(projects);
  const serverRows = await db.select().from(servers);
  const hostedRows = await db.select().from(hostedPlatforms);
  const ownerRows = await db.select().from(projectOwners);
  const viewerRows = await db.select().from(projectViewers);

  return {
    person: new Map(
      personRows.map((p) => [
        p.id,
        toRow(
          {
            name: p.name,
            email: p.email,
            jiraAccountId: p.jiraAccountId,
            teamsUpn: p.teamsUpn,
            access: p.access,
          },
          p.archivedAt,
        ),
      ]),
    ),
    project: new Map(
      projectRows.map((p) => [
        p.id,
        toRow({ name: p.name, description: p.description, stack: p.stack }, p.archivedAt),
      ]),
    ),
    server: new Map(
      serverRows.map((s) => [
        `${s.projectId}/${s.id}`,
        toRow({ hostname: s.hostname, environment: s.environment }, s.archivedAt),
      ]),
    ),
    hosted: new Map(
      hostedRows.map((h) => [
        `${h.projectId}/${h.provider}/${h.externalId}`,
        toRow({}, h.archivedAt),
      ]),
    ),
    owner: new Set(ownerRows.map((o) => `${o.projectId}/${o.role}/${o.personId}`)),
    viewer: new Set(viewerRows.map((v) => `${v.projectId}/${v.personId}`)),
  };
}

function diffFields(from: Fields, to: Fields): FieldChange[] {
  return Object.entries(to)
    .filter(([field, value]) => JSON.stringify(from[field] ?? null) !== JSON.stringify(value))
    .map(([field, value]) => ({ field, from: from[field] ?? null, to: value }));
}

function diffEntity(
  entity: Exclude<Entity, 'owner' | 'viewer'>,
  desired: Map<string, Fields>,
  current: Map<string, Row>,
): Change[] {
  const changes: Change[] = [];
  for (const [key, fields] of desired) {
    const row = current.get(key);
    if (!row) {
      changes.push({ action: 'create', entity, key });
      continue;
    }
    const fieldChanges = diffFields(row.fields, fields);
    if (row.archived) {
      changes.push({
        action: 'restore',
        entity,
        key,
        ...(fieldChanges.length ? { fields: fieldChanges } : {}),
      });
    } else if (fieldChanges.length > 0) {
      changes.push({ action: 'update', entity, key, fields: fieldChanges });
    }
  }
  for (const [key, row] of current) {
    if (!desired.has(key) && !row.archived) changes.push({ action: 'archive', entity, key });
  }
  return changes;
}

function diffAssignments(
  entity: 'owner' | 'viewer',
  desired: Set<string>,
  current: Set<string>,
): Change[] {
  return [
    ...[...current]
      .filter((key) => !desired.has(key))
      .map((key): Change => ({ action: 'remove', entity, key })),
    ...[...desired]
      .filter((key) => !current.has(key))
      .map((key): Change => ({ action: 'add', entity, key })),
  ];
}

/**
 * Compares the configuration with the database and lists what a sync would change,
 * without changing anything.
 */
export async function planSync(db: Executor, config: LoadedConfig): Promise<Change[]> {
  const desired = desiredState(config);
  const current = await currentState(db);

  return [
    ...diffEntity('person', desired.person, current.person),
    ...diffEntity('project', desired.project, current.project),
    ...diffEntity('server', desired.server, current.server),
    ...diffEntity('hosted', desired.hosted, current.hosted),
    ...diffAssignments('owner', desired.owner, current.owner),
    ...diffAssignments('viewer', desired.viewer, current.viewer),
  ];
}

export interface ApplyResult {
  changes: Change[];
  deploymentId: number;
}

/**
 * Brings the database in line with the configuration in one transaction and records
 * the sync in `config_deployments`. Removed entities are archived with their history.
 */
export async function applySync(
  db: Executor,
  config: LoadedConfig,
  options: { commit?: string } = {},
): Promise<ApplyResult> {
  return db.transaction(async (tx) => {
    // Serialise concurrent syncs, e.g. two API instances starting at the same time.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('peregrine-config-sync'))`);

    const changes = await planSync(tx, config);
    const desired = desiredState(config);
    const now = new Date();
    const byAction = (entity: Entity, ...actions: Action[]) =>
      changes.filter((c) => c.entity === entity && actions.includes(c.action));

    for (const change of byAction('person', 'create', 'update', 'restore')) {
      const fields = desired.person.get(change.key) ?? {};
      const values = {
        name: fields.name as string,
        email: fields.email as string,
        jiraAccountId: fields.jiraAccountId as string | null,
        teamsUpn: fields.teamsUpn as string | null,
        access: fields.access as string,
        updatedAt: now,
        archivedAt: null,
      };
      await tx
        .insert(people)
        .values({ id: change.key, ...values })
        .onConflictDoUpdate({ target: people.id, set: values });
    }

    for (const change of byAction('project', 'create', 'update', 'restore')) {
      const fields = desired.project.get(change.key) ?? {};
      const values = {
        name: fields.name as string,
        description: fields.description as string | null,
        stack: fields.stack as string[],
        updatedAt: now,
        archivedAt: null,
      };
      await tx
        .insert(projects)
        .values({ id: change.key, ...values })
        .onConflictDoUpdate({ target: projects.id, set: values });
    }

    for (const change of byAction('server', 'create', 'update', 'restore')) {
      const [projectId = '', id = ''] = change.key.split('/');
      const fields = desired.server.get(change.key) ?? {};
      const values = {
        hostname: fields.hostname as string,
        environment: fields.environment as string,
        updatedAt: now,
        archivedAt: null,
      };
      await tx
        .insert(servers)
        .values({ projectId, id, ...values })
        .onConflictDoUpdate({ target: [servers.projectId, servers.id], set: values });
    }

    for (const change of byAction('hosted', 'create', 'restore')) {
      const [projectId = '', provider = '', externalId = ''] = change.key.split('/');
      await tx
        .insert(hostedPlatforms)
        .values({ projectId, provider, externalId })
        .onConflictDoUpdate({
          target: [hostedPlatforms.projectId, hostedPlatforms.provider, hostedPlatforms.externalId],
          set: { updatedAt: now, archivedAt: null },
        });
    }

    for (const change of byAction('owner', 'remove')) {
      const [projectId = '', role = '', personId = ''] = change.key.split('/');
      await tx
        .delete(projectOwners)
        .where(
          and(
            eq(projectOwners.projectId, projectId),
            eq(projectOwners.role, role),
            eq(projectOwners.personId, personId),
          ),
        );
    }
    for (const change of byAction('owner', 'add')) {
      const [projectId = '', role = '', personId = ''] = change.key.split('/');
      await tx.insert(projectOwners).values({ projectId, role, personId });
    }

    for (const change of byAction('viewer', 'remove')) {
      const [projectId = '', personId = ''] = change.key.split('/');
      await tx
        .delete(projectViewers)
        .where(and(eq(projectViewers.projectId, projectId), eq(projectViewers.personId, personId)));
    }
    for (const change of byAction('viewer', 'add')) {
      const [projectId = '', personId = ''] = change.key.split('/');
      await tx.insert(projectViewers).values({ projectId, personId });
    }

    const archived = { archivedAt: now, updatedAt: now };
    for (const change of byAction('hosted', 'archive')) {
      const [projectId = '', provider = '', externalId = ''] = change.key.split('/');
      await tx
        .update(hostedPlatforms)
        .set(archived)
        .where(
          and(
            eq(hostedPlatforms.projectId, projectId),
            eq(hostedPlatforms.provider, provider),
            eq(hostedPlatforms.externalId, externalId),
          ),
        );
    }
    for (const change of byAction('server', 'archive')) {
      const [projectId = '', id = ''] = change.key.split('/');
      await tx
        .update(servers)
        .set(archived)
        .where(and(eq(servers.projectId, projectId), eq(servers.id, id)));
    }
    for (const change of byAction('project', 'archive')) {
      await tx.update(projects).set(archived).where(eq(projects.id, change.key));
      // Servers of an archived project stop being monitored with it.
      await tx.update(servers).set(archived).where(eq(servers.projectId, change.key));
    }
    for (const change of byAction('person', 'archive')) {
      await tx.update(people).set(archived).where(eq(people.id, change.key));
    }

    const [deployment] = await tx
      .insert(configDeployments)
      .values({ commit: options.commit ?? null, changeCount: changes.length, changes })
      .returning({ id: configDeployments.id });
    if (!deployment) throw new Error('Failed to record the configuration deployment');

    return { changes, deploymentId: deployment.id };
  });
}
