import { and, eq, isNull } from 'drizzle-orm';
import type { Executor } from './database.js';
import { event, insertEvents } from './inventory.js';
import { projects, servers, serverStatus } from './schema.js';

export interface SilentServer {
  projectId: string;
  serverId: string;
}

/**
 * Marks servers whose agent has sent nothing for longer than the project's threshold
 * and records one `agent.silent` event for each. The next reading clears the mark.
 *
 * Several API instances may run this at once: the update only succeeds while the
 * server is still unmarked, so each silence is reported once.
 */
export async function detectSilentAgents(
  db: Executor,
  thresholdSeconds: (projectId: string) => number,
  now: Date = new Date(),
): Promise<SilentServer[]> {
  const candidates = await db
    .select({
      projectId: serverStatus.projectId,
      serverId: serverStatus.serverId,
      lastReceivedAt: serverStatus.lastReceivedAt,
    })
    .from(serverStatus)
    .innerJoin(
      servers,
      and(eq(servers.projectId, serverStatus.projectId), eq(servers.id, serverStatus.serverId)),
    )
    .innerJoin(projects, eq(projects.id, serverStatus.projectId))
    .where(
      and(
        isNull(serverStatus.silentSince),
        isNull(servers.archivedAt),
        isNull(projects.archivedAt),
      ),
    );

  const silent: SilentServer[] = [];
  for (const candidate of candidates) {
    const threshold = thresholdSeconds(candidate.projectId);
    const quietSeconds = (now.getTime() - candidate.lastReceivedAt.getTime()) / 1000;
    if (quietSeconds < threshold) continue;

    const marked = await db.transaction(async (tx) => {
      const updated = await tx
        .update(serverStatus)
        .set({ silentSince: now })
        .where(
          and(
            eq(serverStatus.projectId, candidate.projectId),
            eq(serverStatus.serverId, candidate.serverId),
            isNull(serverStatus.silentSince),
            eq(serverStatus.lastReceivedAt, candidate.lastReceivedAt),
          ),
        )
        .returning({ projectId: serverStatus.projectId });
      if (updated.length === 0) return false;

      await insertEvents(tx, [
        event(candidate, now, null, 'agent.silent', {
          lastReceivedAt: candidate.lastReceivedAt.toISOString(),
          silentForSeconds: Math.round(quietSeconds),
          thresholdSeconds: threshold,
        }),
      ]);
      return true;
    });
    if (marked) silent.push({ projectId: candidate.projectId, serverId: candidate.serverId });
  }
  return silent;
}
