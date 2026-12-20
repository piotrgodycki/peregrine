/** A log group as the agent sends it in a reading. */
export interface LogGroup {
  source: string;
  level: 'fatal' | 'error' | 'warn';
  fingerprint: string;
  message: string;
  count: number;
  firstSeenAt: string;
  lastSeenAt: string;
}

/** The same error across readings and servers, counted once. */
export interface GroupedLog extends LogGroup {
  servers: string[];
}

const LEVEL_RANK = { fatal: 3, error: 2, warn: 1 } as const;

/**
 * Merges the log groups of several readings by source and fingerprint: counts add up,
 * the time span widens, the newest message is kept. The most frequent and most severe
 * come first, and at most `limit` are returned.
 */
export function groupLogs(
  readings: { serverId: string; logs: LogGroup[] }[],
  limit = 20,
): GroupedLog[] {
  const groups = new Map<string, GroupedLog>();
  for (const { serverId, logs } of readings) {
    for (const log of logs) {
      const key = `${log.source}\u0000${log.fingerprint}`;
      const current = groups.get(key);
      if (!current) {
        groups.set(key, { ...log, servers: [serverId] });
        continue;
      }
      current.count += log.count;
      if (log.firstSeenAt < current.firstSeenAt) current.firstSeenAt = log.firstSeenAt;
      if (log.lastSeenAt > current.lastSeenAt) {
        current.lastSeenAt = log.lastSeenAt;
        current.message = log.message;
      }
      if (LEVEL_RANK[log.level] > LEVEL_RANK[current.level]) current.level = log.level;
      if (!current.servers.includes(serverId)) current.servers.push(serverId);
    }
  }
  return [...groups.values()]
    .sort(
      (a, b) =>
        LEVEL_RANK[b.level] - LEVEL_RANK[a.level] ||
        b.count - a.count ||
        b.lastSeenAt.localeCompare(a.lastSeenAt),
    )
    .slice(0, limit);
}
