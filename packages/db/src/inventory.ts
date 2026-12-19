import {
  diffSnapshots,
  type InventoryEvent,
  type InventoryItem,
  itemKey,
  type ProcessState,
  snapshotFromReading,
} from '@peregrine/inventory';
import { metricsFromReading } from '@peregrine/rules';
import type { Reading } from '@peregrine/schema';
import { and, eq, lt, sql } from 'drizzle-orm';
import type { AuthenticatedAgent } from './agent-tokens.js';
import type { Executor } from './database.js';
import { events, inventoryComponents, serverStatus } from './schema.js';

// Keeps each insert well under PostgreSQL's limit of 65,535 bound parameters.
const BATCH_SIZE = 500;

export interface InventoryUpdate {
  /** `stale` when the reading is older than the newest one already applied. */
  inventory: 'updated' | 'stale';
  events: number;
}

type NewEvent = typeof events.$inferInsert;

/** Every event type the central service records. */
export type EventType =
  | InventoryEvent['type']
  | 'agent.silent'
  | 'agent.resumed'
  | 'vulnerability.found'
  | 'vulnerability.resolved';

/**
 * Applies an accepted reading to the server's inventory and status, and records the
 * events found on the way. Runs inside the transaction that stored the reading.
 */
export async function applyReading(
  tx: Executor,
  agent: AuthenticatedAgent,
  reading: Reading,
  now: Date,
): Promise<InventoryUpdate> {
  const server = and(
    eq(serverStatus.projectId, agent.projectId),
    eq(serverStatus.serverId, agent.serverId),
  );
  const [status] = await tx.select().from(serverStatus).where(server).for('update');
  const collectedAt = new Date(reading.collectedAt);
  const newEvents: NewEvent[] = [];

  if (status?.silentSince) {
    newEvents.push(
      event(agent, now, reading.readingId, 'agent.resumed', {
        silentSince: status.silentSince.toISOString(),
        silentForSeconds: Math.round((now.getTime() - status.silentSince.getTime()) / 1000),
      }),
    );
  }

  const isNewest = !status || collectedAt > status.lastCollectedAt;
  if (isNewest) {
    const previous = status
      ? {
          components: await currentInventory(tx, agent),
          processes: status.processes as ProcessState[],
        }
      : undefined;
    const next = snapshotFromReading(reading);
    for (const found of diffSnapshots(previous, next)) {
      newEvents.push(event(agent, collectedAt, reading.readingId, found.type, found.details));
    }
    await replaceInventory(tx, agent, next.components, now);
  }

  const values = {
    projectId: agent.projectId,
    serverId: agent.serverId,
    lastReceivedAt: now,
    silentSince: null,
    ...(isNewest
      ? {
          lastReadingId: reading.readingId,
          lastCollectedAt: collectedAt,
          agentName: reading.agent.name,
          agentVersion: reading.agent.version,
          reportedHostname: reading.host.hostname,
          processes: snapshotFromReading(reading).processes,
          metrics: metricsFromReading(reading, status?.lastCollectedAt),
        }
      : {}),
  };
  if (status) {
    await tx.update(serverStatus).set(values).where(server);
  } else {
    await tx.insert(serverStatus).values({
      ...values,
      lastReadingId: reading.readingId,
      lastCollectedAt: collectedAt,
      agentName: reading.agent.name,
      agentVersion: reading.agent.version,
      reportedHostname: reading.host.hostname,
    });
  }

  await insertEvents(tx, newEvents);
  return { inventory: isNewest ? 'updated' : 'stale', events: newEvents.length };
}

export function event(
  agent: Pick<AuthenticatedAgent, 'projectId' | 'serverId'>,
  occurredAt: Date,
  readingId: string | null,
  type: EventType,
  details: object,
): NewEvent {
  return {
    projectId: agent.projectId,
    serverId: agent.serverId,
    type,
    occurredAt,
    readingId,
    details,
  };
}

export async function insertEvents(tx: Executor, rows: NewEvent[]): Promise<void> {
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    await tx.insert(events).values(rows.slice(i, i + BATCH_SIZE));
  }
}

async function currentInventory(tx: Executor, agent: AuthenticatedAgent): Promise<InventoryItem[]> {
  const rows = await tx
    .select()
    .from(inventoryComponents)
    .where(
      and(
        eq(inventoryComponents.projectId, agent.projectId),
        eq(inventoryComponents.serverId, agent.serverId),
      ),
    );
  return rows.map((row) => ({
    key: itemKey(row.ecosystem, row.name, row.location),
    ecosystem: row.ecosystem,
    name: row.name,
    version: row.version,
    location: row.location,
    purl: row.purl,
    direct: row.direct,
    active: row.active,
  }));
}

/**
 * Upserts every component of the new snapshot with `lastSeenAt = now`, then deletes
 * the server's rows that were not touched: those are the components that disappeared.
 */
async function replaceInventory(
  tx: Executor,
  agent: AuthenticatedAgent,
  items: InventoryItem[],
  now: Date,
): Promise<void> {
  for (let i = 0; i < items.length; i += BATCH_SIZE) {
    const rows = items.slice(i, i + BATCH_SIZE).map((item) => ({
      projectId: agent.projectId,
      serverId: agent.serverId,
      ecosystem: item.ecosystem,
      name: item.name,
      location: item.location,
      version: item.version,
      purl: item.purl,
      direct: item.direct,
      active: item.active,
      firstSeenAt: now,
      versionChangedAt: now,
      lastSeenAt: now,
    }));
    await tx
      .insert(inventoryComponents)
      .values(rows)
      .onConflictDoUpdate({
        target: [
          inventoryComponents.projectId,
          inventoryComponents.serverId,
          inventoryComponents.ecosystem,
          inventoryComponents.name,
          inventoryComponents.location,
        ],
        set: {
          version: sql`excluded.version`,
          purl: sql`excluded.purl`,
          direct: sql`excluded.direct`,
          active: sql`excluded.active`,
          lastSeenAt: sql`excluded.last_seen_at`,
          versionChangedAt: sql`case when ${inventoryComponents.version} = excluded.version then ${inventoryComponents.versionChangedAt} else excluded.version_changed_at end`,
        },
      });
  }

  await tx
    .delete(inventoryComponents)
    .where(
      and(
        eq(inventoryComponents.projectId, agent.projectId),
        eq(inventoryComponents.serverId, agent.serverId),
        lt(inventoryComponents.lastSeenAt, now),
      ),
    );
}
