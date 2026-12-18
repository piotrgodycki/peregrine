import type { Reading } from '@peregrine/schema';
import { and, eq } from 'drizzle-orm';
import type { AuthenticatedAgent } from './agent-tokens.js';
import type { Executor } from './database.js';
import { agentTokens, readings } from './schema.js';

export interface StoredReading {
  /** `duplicate` when the server already sent a reading with this `readingId`. */
  status: 'accepted' | 'duplicate';
  readingId: string;
  receivedAt: Date;
}

/**
 * Stores a validated reading for the server the agent authenticated as, once per
 * `readingId`, and records when the token was last used.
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
    if (row)
      return { status: 'accepted', readingId: reading.readingId, receivedAt: row.receivedAt };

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
    };
  });
}
