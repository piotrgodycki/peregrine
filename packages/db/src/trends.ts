import { and, asc, eq, gte, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Executor } from './database.js';
import { incidents, projects, readings } from './schema.js';

/*
 * Numbers over time, ready to draw: incidents by day, week or month, and the load of
 * servers. Counted here so that nobody, a language model included, has to count rows.
 */

export type TrendPeriod = 'day' | 'week' | 'month';

export interface IncidentTrend {
  /** First days of the days or weeks (`YYYY-MM-DD`), or months (`YYYY-MM`), oldest first. */
  periods: string[];
  /** Incidents opened in each period, by group; only groups that have any. */
  opened: { group: string; counts: number[] }[];
  /** Incidents resolved in each period. */
  resolved: number[];
}

export interface IncidentTrendFilter {
  projectIds: string[];
  period: TrendPeriod;
  /** How many periods, ending with the current one. */
  last: number;
  groupBy: 'severity' | 'project';
  /** IANA time zone in which days begin. */
  timeZone: string;
}

const DAY_MS = 24 * 60 * 60_000;
const SEVERITIES = ['critical', 'high', 'medium', 'low'];

export async function incidentTrend(
  db: Executor,
  filter: IncidentTrendFilter,
  now: Date = new Date(),
): Promise<IncidentTrend> {
  const { period, timeZone } = filter;
  const periodOf = (at: Date) => periodStart(localDate(at, timeZone), period);
  const periods = [periodOf(now)];
  while (periods.length < filter.last) {
    // The day before a period starts belongs to the previous one.
    const before = new Date(startDate(periods[0] ?? '').getTime() - DAY_MS);
    periods.unshift(periodStart(before.toISOString().slice(0, 10), period));
  }
  // A day earlier, as the first day begins up to 14 hours before it does in UTC.
  const from = new Date(startDate(periods[0] ?? '').getTime() - DAY_MS);

  const rows = await db
    .select({
      projectId: incidents.projectId,
      severity: incidents.severity,
      openedAt: incidents.openedAt,
      resolvedAt: incidents.resolvedAt,
    })
    .from(incidents)
    .innerJoin(projects, eq(projects.id, incidents.projectId))
    .where(
      and(
        isNull(projects.archivedAt),
        inArray(incidents.projectId, filter.projectIds),
        or(gte(incidents.openedAt, from), gte(incidents.resolvedAt, from)),
      ),
    );

  const zeros = () => periods.map(() => 0);
  const count = (counts: number[], at: Date | null) => {
    const index = at ? periods.indexOf(periodOf(at)) : -1;
    if (index >= 0) counts[index] = (counts[index] ?? 0) + 1;
  };
  const resolved = zeros();
  const groups = new Map<string, number[]>();
  for (const row of rows) {
    const group = filter.groupBy === 'project' ? row.projectId : row.severity;
    const counts = groups.get(group) ?? zeros();
    groups.set(group, counts);
    count(counts, row.openedAt);
    count(resolved, row.resolvedAt);
  }
  const order = (group: string) =>
    filter.groupBy === 'severity' ? String(SEVERITIES.indexOf(group)) : group;
  return {
    periods,
    opened: [...groups]
      .filter(([, counts]) => counts.some((n) => n > 0))
      .sort(([a], [b]) => order(a).localeCompare(order(b)))
      .map(([group, counts]) => ({ group, counts })),
    resolved,
  };
}

export interface ServerLoad {
  serverId: string;
  points: {
    /** When the interval began. */
    at: Date;
    /** Averages over the interval; null when the agent did not report the value. */
    cpuPercent: number | null;
    memoryPercent: number | null;
    /** The fullest disk's highest value. */
    diskPercent: number | null;
  }[];
}

const MAX_POINTS = 48;
const INTERVALS_MINUTES = [5, 15, 30, 60, 120, 240, 360, 720, 1440];

/** CPU, memory and disk use of a project's servers over the last hours, at most 49 points each. */
export async function serverLoad(
  db: Executor,
  filter: { projectId: string; serverId?: string; hours: number },
  now: Date = new Date(),
): Promise<{ intervalMinutes: number; servers: ServerLoad[] }> {
  const minutes = filter.hours * 60;
  const intervalMinutes = INTERVALS_MINUTES.find((m) => minutes / m <= MAX_POINTS) ?? 1440;
  const step = sql.raw(String(intervalMinutes * 60));
  const bucket = sql<number>`(floor(extract(epoch from ${readings.collectedAt}) / ${step}) * ${step})::float8`;
  const host = sql`${readings.payload} -> 'host'`;
  const rows = await db
    .select({
      serverId: readings.serverId,
      at: bucket,
      cpuPercent: sql<
        number | null
      >`round(avg((${host} -> 'cpu' ->> 'usagePercent')::numeric), 1)::float8`,
      memoryPercent: sql<
        number | null
      >`round(avg(100 * (${host} -> 'memory' ->> 'usedBytes')::numeric / nullif((${host} -> 'memory' ->> 'totalBytes')::numeric, 0)), 1)::float8`,
      diskPercent: sql<number | null>`round(max((
        select max(100 * (disk ->> 'usedBytes')::numeric / nullif((disk ->> 'totalBytes')::numeric, 0))
        from jsonb_array_elements(coalesce(${host} -> 'disks', '[]'::jsonb)) as disk
      )), 1)::float8`,
    })
    .from(readings)
    .where(
      and(
        eq(readings.projectId, filter.projectId),
        filter.serverId ? eq(readings.serverId, filter.serverId) : undefined,
        gte(readings.collectedAt, new Date(now.getTime() - minutes * 60_000)),
      ),
    )
    .groupBy(readings.serverId, bucket)
    .orderBy(asc(readings.serverId), asc(bucket));

  const servers = new Map<string, ServerLoad>();
  for (const { serverId, at, ...values } of rows) {
    const server = servers.get(serverId) ?? { serverId, points: [] };
    servers.set(serverId, server);
    server.points.push({ at: new Date(at * 1000), ...values });
  }
  return { intervalMinutes, servers: [...servers.values()] };
}

/** `YYYY-MM-DD` of a moment in a time zone. */
function localDate(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' }).format(at);
}

function periodStart(date: string, period: TrendPeriod): string {
  if (period === 'month') return date.slice(0, 7);
  if (period === 'day') return date;
  const day = new Date(date);
  const sinceMonday = (day.getUTCDay() + 6) % 7;
  return new Date(day.getTime() - sinceMonday * DAY_MS).toISOString().slice(0, 10);
}

/** The first day of a period, at midnight UTC. */
function startDate(period: string): Date {
  return new Date(period.length === 7 ? `${period}-01` : period);
}
