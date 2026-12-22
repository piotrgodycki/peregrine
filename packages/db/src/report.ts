import type { LoadedConfig } from '@peregrine/config';
import { compareVersions } from '@peregrine/inventory';
import { and, eq, lt } from 'drizzle-orm';
import { aiUsageByMonth } from './ai.js';
import type { Executor } from './database.js';
import { listInventory } from './queries.js';
import { renderMonthlyReport } from './report-text.js';
import { incidents, notifications } from './schema.js';
import { listFindings } from './vulnerabilities.js';

const SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;
type Severity = (typeof SEVERITIES)[number];

/** Minutes from one moment to another, as a median and a 90th percentile. */
export interface Durations {
  count: number;
  medianMinutes: number | null;
  p90Minutes: number | null;
}

export interface IncidentStats {
  opened: Record<Severity, number> & { total: number };
  resolved: number;
  /** Open or acknowledged when the month ended. */
  openAtEnd: number;
  /** From opening to acknowledgement, for incidents acknowledged in the month. */
  timeToAcknowledge: Durations;
  /** From opening to resolution, for incidents resolved in the month. */
  timeToResolve: Durations;
}

export interface OutdatedComponent {
  ecosystem: string;
  name: string;
  /** The newest version anywhere in the inventory. */
  newest: string;
  behind: { projectId: string; serverId: string; version: string }[];
}

export interface ReportFinding {
  projectId: string;
  serverId: string;
  purl: string;
  advisoryId: string;
  severity: string;
  summary: string;
  fixedVersions: string[];
}

export interface MonthlyReport {
  /** `YYYY-MM`, UTC. */
  month: string;
  from: Date;
  to: Date;
  organization: string;
  totals: IncidentStats;
  projects: ({ id: string; name: string } & IncidentStats)[];
  /** Open vulnerability findings now, most severe first. */
  findings: ReportFinding[];
  /** Components running in a lower version somewhere than elsewhere in the inventory. */
  outdated: OutdatedComponent[];
  costs: {
    /** Finished AI analyses and their spend by month, oldest first, up to the report's month. */
    ai: { month: string; analyses: number; costUsd: number }[];
    /** Incidents of cost rules opened in the month. */
    costIncidents: number;
  };
}

/** The first moment of a `YYYY-MM` month and of the next one, UTC. */
export function monthRange(month: string): { from: Date; to: Date } {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!match) throw new Error(`"${month}" is not a month; use YYYY-MM.`);
  const year = Number(match[1]);
  const index = Number(match[2]) - 1;
  return { from: new Date(Date.UTC(year, index, 1)), to: new Date(Date.UTC(year, index + 1, 1)) };
}

/** The month before the one `date` falls in, as `YYYY-MM`. */
export function previousMonth(date: Date): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, 1));
  return d.toISOString().slice(0, 7);
}

/**
 * Gathers a month's report from the database: incidents and reaction times per project,
 * outdated versions and open findings as they are now, and the cost trend.
 */
export async function buildMonthlyReport(
  db: Executor,
  config: LoadedConfig,
  month: string,
): Promise<MonthlyReport> {
  const { from, to } = monthRange(month);
  const rows = await db.select().from(incidents).where(lt(incidents.openedAt, to));
  const inMonth = (date: Date | null) => date !== null && date >= from && date < to;

  const stats = (projectId?: string): IncidentStats => {
    const own = rows.filter((i) => !projectId || i.projectId === projectId);
    const opened = own.filter((i) => inMonth(i.openedAt));
    const counts = Object.fromEntries(
      SEVERITIES.map((s) => [s, opened.filter((i) => i.severity === s).length]),
    ) as Record<Severity, number>;
    const resolved = own.filter((i) => inMonth(i.resolvedAt));
    const acknowledged = own.filter((i) => inMonth(i.acknowledgedAt));
    return {
      opened: { ...counts, total: opened.length },
      resolved: resolved.length,
      openAtEnd: own.filter((i) => !i.resolvedAt || i.resolvedAt >= to).length,
      timeToAcknowledge: durations(
        acknowledged.map((i) => minutes(i.openedAt, i.acknowledgedAt ?? i.openedAt)),
      ),
      timeToResolve: durations(
        resolved.map((i) => minutes(i.openedAt, i.resolvedAt ?? i.openedAt)),
      ),
    };
  };

  const [findings, inventory, usage] = await Promise.all([
    listFindings(db),
    listInventory(db),
    aiUsageByMonth(db, 24),
  ]);

  return {
    month,
    from,
    to,
    organization: config.peregrine.organization,
    totals: stats(),
    projects: config.projects.map((p) => ({ id: p.id, name: p.project.name, ...stats(p.id) })),
    findings: findings.map((f) => ({
      projectId: f.projectId,
      serverId: f.serverId,
      purl: f.purl,
      advisoryId: f.advisoryId,
      severity: f.severity,
      summary: f.summary,
      fixedVersions: f.fixedVersions,
    })),
    outdated: outdatedComponents(inventory),
    costs: {
      ai: usage
        .filter((u) => u.month <= month)
        .slice(0, 6)
        .reverse()
        .map(({ month: m, done, costUsd }) => ({ month: m, analyses: done, costUsd })),
      costIncidents: rows.filter((i) => i.ruleType === 'cost' && inMonth(i.openedAt)).length,
    },
  };
}

function minutes(from: Date, to: Date): number {
  return Math.max(0, (to.getTime() - from.getTime()) / 60_000);
}

function durations(values: number[]): Durations {
  if (values.length === 0) return { count: 0, medianMinutes: null, p90Minutes: null };
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) =>
    sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)] ?? 0;
  return {
    count: values.length,
    medianMinutes: Math.round(at(0.5)),
    p90Minutes: Math.round(at(0.9)),
  };
}

/** Components with more than one version in the inventory, listing where the older ones run. */
function outdatedComponents(
  inventory: {
    projectId: string;
    serverId: string;
    ecosystem: string;
    name: string;
    version: string;
  }[],
): OutdatedComponent[] {
  const byName = new Map<string, typeof inventory>();
  for (const row of inventory) {
    const key = `${row.ecosystem}\u0000${row.name}`;
    byName.set(key, [...(byName.get(key) ?? []), row]);
  }
  const outdated: OutdatedComponent[] = [];
  for (const rows of byName.values()) {
    const newest = rows.reduce((a, b) => (compareVersions(b.version, a.version) > 0 ? b : a));
    const behind = [
      ...new Map(
        rows
          .filter((r) => compareVersions(r.version, newest.version) < 0)
          .map(({ projectId, serverId, version }) => [
            `${projectId}/${serverId}/${version}`,
            { projectId, serverId, version },
          ]),
      ).values(),
    ];
    if (behind.length > 0) {
      outdated.push({
        ecosystem: newest.ecosystem,
        name: newest.name,
        newest: newest.version,
        behind,
      });
    }
  }
  return outdated.sort((a, b) => b.behind.length - a.behind.length || a.name.localeCompare(b.name));
}

/** Reports are queued only in the first days of a month, not on a deploy mid-month. */
const QUEUE_WITHIN_DAYS = 3;

/**
 * Puts last month's report in the notification outbox, once per channel: by email to
 * `reports.recipients` and to the `reports.discord` channel. Several workers may try; the
 * database keeps one per channel. Returns the month queued, or undefined when there was
 * nothing to do.
 */
export async function queueMonthlyReport(
  db: Executor,
  config: LoadedConfig,
  now: Date = new Date(),
): Promise<string | undefined> {
  const reports = config.peregrine.reports;
  const targets: { channel: string; recipients: string[] }[] = [];
  if (reports?.recipients && config.peregrine.channels.email) {
    const ids = reports.recipients;
    const emails = config.people.people.filter((p) => ids.includes(p.id)).map((p) => p.email);
    targets.push({ channel: 'email', recipients: emails });
  }
  if (reports?.discord) targets.push({ channel: 'discord:reports', recipients: [] });
  if (targets.length === 0 || now.getUTCDate() > QUEUE_WITHIN_DAYS) return undefined;

  const month = previousMonth(now);
  const queued = await db
    .select({ channel: notifications.channel })
    .from(notifications)
    .where(and(eq(notifications.kind, 'report'), eq(notifications.reportMonth, month)));
  const missing = targets.filter((t) => !queued.some((q) => q.channel === t.channel));
  if (missing.length === 0) return undefined;

  const { subject, text } = renderMonthlyReport(await buildMonthlyReport(db, config, month));
  const inserted = await db
    .insert(notifications)
    .values(
      missing.map((target) => ({
        kind: 'report',
        reportMonth: month,
        channel: target.channel,
        recipients: target.recipients,
        cc: [],
        subject,
        body: text,
        status: 'pending',
        nextAttemptAt: now,
        createdAt: now,
      })),
    )
    .onConflictDoNothing()
    .returning({ id: notifications.id });
  return inserted.length > 0 ? month : undefined;
}
