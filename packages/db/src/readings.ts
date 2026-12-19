import type { Reading } from '@peregrine/schema';
import { and, eq } from 'drizzle-orm';
import type { AuthenticatedAgent } from './agent-tokens.js';
import type { Executor } from './database.js';
import { applyReading, type InventoryUpdate } from './inventory.js';
import { agentTokens, readings } from './schema.js';

export interface StoredReading {
  /** `duplicate` when the server already sent a reading with this `readingId`. */
  status: 'accepted' | 'duplicate';
  readingId: string;
  receivedAt: Date;
  /** `unchanged` for a duplicate, which is not applied again. */
  inventory: InventoryUpdate['inventory'] | 'unchanged';
  events: number;
}

/**
 * Stores a validated reading for the server the agent authenticated as, once per
 * `readingId`, applies it to the server's inventory and records when the token was
 * last used.
 */
export async function storeReading(
  db: Executor,
  agent: AuthenticatedAgent,
  reading: Reading,
  now: Date = new Date(),
): Promise<StoredReading> {
  return db.transaction(async (tx) => {
    const inserted = await tx
      .insert(readings)
      .values({
        projectId: agent.projectId,
        serverId: agent.serverId,
        readingId: reading.readingId,
        tokenId: agent.tokenId,
        formatVersion: reading.version,
        agentName: reading.agent.name,
        agentVersion: reading.agent.version,
        collectedAt: new Date(reading.collectedAt),
        receivedAt: now,
        payload: reading,
      })
      .onConflictDoNothing({
        target: [readings.projectId, readings.serverId, readings.readingId],
      })
      .returning({ receivedAt: readings.receivedAt });
    await tx.update(agentTokens).set({ lastUsedAt: now }).where(eq(agentTokens.id, agent.tokenId));

    const [row] = inserted;
    if (row) {
      const update = await applyReading(tx, agent, reading, now);
      return {
        status: 'accepted',
        readingId: reading.readingId,
        receivedAt: row.receivedAt,
        ...update,
      };
    }

    const [existing] = await tx
      .select({ receivedAt: readings.receivedAt })
      .from(readings)
      .where(
        and(
          eq(readings.projectId, agent.projectId),
          eq(readings.serverId, agent.serverId),
          eq(readings.readingId, reading.readingId),
        ),
      )
      .limit(1);
    return {
      status: 'duplicate',
      readingId: reading.readingId,
      receivedAt: existing?.receivedAt ?? now,
      inventory: 'unchanged',
      events: 0,
    };
  });
}
