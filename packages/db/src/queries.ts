import { compareVersions } from '@peregrine/inventory';
import { and, asc, desc, eq, gte, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import type { Executor } from './database.js';
import { events, inventoryComponents, projects, servers, serverStatus } from './schema.js';

/*
 * Read-side queries over the inventory, server status and events. Only servers and
 * projects present in the deployed configuration are shown.
 */

export interface InventoryRow {
  projectId: string;
  serverId: string;
  ecosystem: string;
  name: string;
  version: string;
  location: string;
  purl: string;
  lastSeenAt: Date;
}

export interface InventoryFilter {
  projectId?: string;
  serverId?: string;
  ecosystem?: string;
}

export interface FindFilter {
  /** A package name (`next`, `@sentry/nextjs`, `org.apache.commons:commons-text`) or a PURL without version (`pkg:npm/next`). */
  name: string;
  ecosystem?: string;
  /** Only versions lower than this one. */
  below?: string;
  /** Only versions equal to or higher than this one. */
  atLeast?: string;
}

const activeServer = and(isNull(servers.archivedAt), isNull(projects.archivedAt));

const inventoryColumns = {
  projectId: inventoryComponents.projectId,
  serverId: inventoryComponents.serverId,
  ecosystem: inventoryComponents.ecosystem,
  name: inventoryComponents.name,
  version: inventoryComponents.version,
  location: inventoryComponents.location,
  purl: inventoryComponents.purl,
  lastSeenAt: inventoryComponents.lastSeenAt,
};

async function queryInventory(db: Executor, where: (SQL | undefined)[]): Promise<InventoryRow[]> {
  return db
    .select(inventoryColumns)
    .from(inventoryComponents)
    .innerJoin(
      servers,
      and(
        eq(servers.projectId, inventoryComponents.projectId),
        eq(servers.id, inventoryComponents.serverId),
      ),
    )
    .innerJoin(projects, eq(projects.id, inventoryComponents.projectId))
    .where(and(activeServer, ...where))
    .orderBy(
      asc(inventoryComponents.projectId),
      asc(inventoryComponents.serverId),
      asc(inventoryComponents.ecosystem),
      asc(inventoryComponents.name),
      asc(inventoryComponents.location),
    );
}

export async function listInventory(
  db: Executor,
  filter: InventoryFilter = {},
): Promise<InventoryRow[]> {
  return queryInventory(db, [
    filter.projectId ? eq(inventoryComponents.projectId, filter.projectId) : undefined,
    filter.serverId ? eq(inventoryComponents.serverId, filter.serverId) : undefined,
    filter.ecosystem ? eq(inventoryComponents.ecosystem, filter.ecosystem) : undefined,
  ]);
}

/** Where a component runs, optionally only in a version range; lowest versions first. */
export async function findComponents(db: Executor, filter: FindFilter): Promise<InventoryRow[]> {
  const byPurl = filter.name.startsWith('pkg:');
  const rows = await queryInventory(db, [
    byPurl
      ? sql`${inventoryComponents.purl} like ${`${escapeLike(filter.name)}@%`}`
      : sql`lower(${inventoryComponents.name}) = ${filter.name.toLowerCase()}`,
    filter.ecosystem ? eq(inventoryComponents.ecosystem, filter.ecosystem) : undefined,
  ]);
  return rows
    .filter((row) => !filter.below || compareVersions(row.version, filter.below) < 0)
    .filter((row) => !filter.atLeast || compareVersions(row.version, filter.atLeast) >= 0)
    .sort((a, b) => compareVersions(a.version, b.version));
}

export interface ServerOverview {
  projectId: string;
  serverId: string;
  hostname: string;
  environment: string;
  /** `never` until the first reading arrives. */
  status: 'reporting' | 'silent' | 'never';
  lastReceivedAt: Date | null;
  silentSince: Date | null;
  agent: string | null;
  components: number;
}

export async function listServers(
  db: Executor,
  filter: { projectId?: string } = {},
): Promise<ServerOverview[]> {
  const componentCount = db
    .select({
      projectId: inventoryComponents.projectId,
      serverId: inventoryComponents.serverId,
      count: sql<number>`count(*)::int`.as('count'),
    })
    .from(inventoryComponents)
    .groupBy(inventoryComponents.projectId, inventoryComponents.serverId)
    .as('component_count');

  const rows = await db
    .select({
      projectId: servers.projectId,
      serverId: servers.id,
      hostname: servers.hostname,
      environment: servers.environment,
      lastReceivedAt: serverStatus.lastReceivedAt,
      silentSince: serverStatus.silentSince,
      agentName: serverStatus.agentName,
      agentVersion: serverStatus.agentVersion,
      components: sql<number>`coalesce(${componentCount.count}, 0)`,
    })
    .from(servers)
    .innerJoin(projects, eq(projects.id, servers.projectId))
    .leftJoin(
      serverStatus,
      and(eq(serverStatus.projectId, servers.projectId), eq(serverStatus.serverId, servers.id)),
    )
    .leftJoin(
      componentCount,
      and(eq(componentCount.projectId, servers.projectId), eq(componentCount.serverId, servers.id)),
    )
    .where(
      and(activeServer, filter.projectId ? eq(servers.projectId, filter.projectId) : undefined),
    )
    .orderBy(asc(servers.projectId), asc(servers.id));

  return rows.map((row) => ({
    projectId: row.projectId,
    serverId: row.serverId,
    hostname: row.hostname,
    environment: row.environment,
    status: !row.lastReceivedAt ? 'never' : row.silentSince ? 'silent' : 'reporting',
    lastReceivedAt: row.lastReceivedAt,
    silentSince: row.silentSince,
    agent: row.agentName ? `${row.agentName} ${row.agentVersion ?? ''}`.trim() : null,
    components: row.components,
  }));
}

export interface EventRow {
  id: number;
  projectId: string;
  serverId: string;
  type: string;
  occurredAt: Date;
  details: unknown;
}

export interface EventFilter {
  projectId?: string;
  serverId?: string;
  types?: string[];
  since?: Date;
  limit?: number;
}

/** Events, newest first. */
export async function listEvents(db: Executor, filter: EventFilter = {}): Promise<EventRow[]> {
  return db
    .select({
      id: events.id,
      projectId: events.projectId,
      serverId: events.serverId,
      type: events.type,
      occurredAt: events.occurredAt,
      details: events.details,
    })
    .from(events)
    .where(
      and(
        filter.projectId ? eq(events.projectId, filter.projectId) : undefined,
        filter.serverId ? eq(events.serverId, filter.serverId) : undefined,
        filter.types && filter.types.length > 0 ? inArray(events.type, filter.types) : undefined,
        filter.since ? gte(events.occurredAt, filter.since) : undefined,
      ),
    )
    .orderBy(desc(events.occurredAt), desc(events.id))
    .limit(filter.limit ?? 100);
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}
