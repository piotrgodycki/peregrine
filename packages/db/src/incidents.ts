import { effectiveRules, type LoadedConfig } from '@peregrine/config';
import {
  advanceConditions,
  conditionKey,
  type FindingState,
  type Metrics,
  type Observation,
  observeProject,
  type ServerState,
} from '@peregrine/rules';
import { durationSeconds, type Rule } from '@peregrine/schema';
import { and, desc, eq, gte, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { Executor } from './database.js';
import { enqueueAnalyses } from './ai.js';
import { enqueueJiraActions, reopenUnconfirmedFixes } from './jira.js';
import { enqueueNotifications } from './notifications.js';
import {
  advisories,
  findings,
  incidentEvents,
  incidents,
  people,
  projects,
  ruleConditions,
  servers,
  serverStatus,
} from './schema.js';
import { severityRank } from './severity.js';

// Any constant works; with the project's hash it serialises evaluations of one project.
const EVALUATION_LOCK = 7_364_202;

export type IncidentStatus = 'open' | 'acknowledged' | 'resolved';
export type IncidentRow = typeof incidents.$inferSelect;
export type IncidentEventRow = typeof incidentEvents.$inferSelect;

/** An incident change people may need to hear about. */
export interface IncidentChange {
  kind: 'opened' | 'reopened' | 'escalated' | 'resolved';
  incident: IncidentRow;
  /** For `escalated`. */
  previousSeverity?: string;
}

export interface EvaluationSummary {
  opened: number;
  reopened: number;
  updated: number;
  resolved: number;
  /** Messages put in the outbox. */
  notifications: number;
  /** Jira calls put in the outbox. */
  jiraActions: number;
  /** AI analyses queued. */
  aiAnalyses: number;
}

/** Rule types whose conditions the central service cannot observe yet. */
const UNOBSERVED: ReadonlySet<Rule['type']> = new Set(['cost']);
/** Rule types that depend on a server's readings, unknown while its agent is silent. */
const FROM_READINGS: ReadonlySet<string> = new Set(['threshold', 'process']);

/**
 * Evaluates a project's rules against the newest state of its servers and its open
 * findings, and opens, updates, reopens or resolves its incidents to match.
 */
export async function evaluateProject(
  db: Executor,
  config: LoadedConfig,
  projectId: string,
  now: Date = new Date(),
): Promise<EvaluationSummary> {
  const configured = config.projects.some((p) => p.id === projectId);
  const rules = configured ? effectiveRules(config, projectId) : [];
  const reopenWithinMs = durationSeconds(config.peregrine.incidents.reopenWithin) * 1000;

  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${EVALUATION_LOCK}, hashtext(${projectId}))`);

    const { observations, silentServers } = observeProject(
      rules,
      await loadServers(tx, projectId),
      await loadFindings(tx, projectId),
    );
    const firing = await updateConditions(tx, projectId, observations);
    const { summary, changes } = await reconcile(
      tx,
      projectId,
      rules,
      firing,
      new Set(silentServers),
      reopenWithinMs,
      now,
    );
    const notifications = await enqueueNotifications(tx, config, changes, now);
    const jiraActions =
      (await enqueueJiraActions(tx, config, changes, now)) +
      (await reopenUnconfirmedFixes(tx, config, projectId, now));
    const aiAnalyses = await enqueueAnalyses(tx, config, changes, now);
    return { ...summary, notifications, jiraActions, aiAnalyses };
  });
}

async function loadServers(db: Executor, projectId: string): Promise<ServerState[]> {
  const rows = await db
    .select({
      serverId: servers.id,
      metrics: serverStatus.metrics,
      processes: serverStatus.processes,
      silentSince: serverStatus.silentSince,
    })
    .from(servers)
    .leftJoin(
      serverStatus,
      and(eq(serverStatus.projectId, servers.projectId), eq(serverStatus.serverId, servers.id)),
    )
    .where(and(eq(servers.projectId, projectId), isNull(servers.archivedAt)));
  return rows.map((row) => ({
    serverId: row.serverId,
    ...(row.metrics ? { metrics: row.metrics as Metrics } : {}),
    processes: (row.processes ?? []) as ServerState['processes'],
    silentSince: row.silentSince,
  }));
}

async function loadFindings(db: Executor, projectId: string): Promise<FindingState[]> {
  const rows = await db
    .select({
      serverId: findings.serverId,
      advisoryId: findings.advisoryId,
      aliases: advisories.aliases,
      summary: advisories.summary,
      severity: findings.severity,
      name: findings.name,
      version: findings.version,
      fixedVersions: findings.fixedVersions,
      lastConfirmedAt: findings.lastConfirmedAt,
    })
    .from(findings)
    .innerJoin(advisories, eq(advisories.id, findings.advisoryId))
    .innerJoin(
      servers,
      and(eq(servers.projectId, findings.projectId), eq(servers.id, findings.serverId)),
    )
    .where(
      and(
        eq(findings.projectId, projectId),
        isNull(findings.resolvedAt),
        isNull(servers.archivedAt),
      ),
    );
  return rows.map((row) => ({ ...row, severity: row.severity as FindingState['severity'] }));
}

/** Stores where each condition stands and returns the observations that fire. */
async function updateConditions(
  db: Executor,
  projectId: string,
  observations: Observation[],
): Promise<Map<string, Observation>> {
  const previous = await db
    .select()
    .from(ruleConditions)
    .where(eq(ruleConditions.projectId, projectId));
  const states = advanceConditions(
    new Map(previous.map((c) => [conditionKey(c), c.since])),
    observations,
  );

  await db.delete(ruleConditions).where(eq(ruleConditions.projectId, projectId));
  if (observations.length > 0) {
    await db.insert(ruleConditions).values(
      observations.map((o, i) => ({
        projectId,
        ruleId: o.ruleId,
        subject: o.subject,
        since: states[i]?.since ?? o.observedAt,
        firing: states[i]?.firing ?? false,
      })),
    );
  }
  return new Map(observations.filter((_, i) => states[i]?.firing).map((o) => [conditionKey(o), o]));
}

async function reconcile(
  db: Executor,
  projectId: string,
  rules: Rule[],
  firing: Map<string, Observation>,
  silentServers: ReadonlySet<string>,
  reopenWithinMs: number,
  now: Date,
): Promise<{
  summary: Omit<EvaluationSummary, 'notifications' | 'jiraActions' | 'aiAnalyses'>;
  changes: IncidentChange[];
}> {
  const summary = { opened: 0, reopened: 0, updated: 0, resolved: 0 };
  const changes: IncidentChange[] = [];
  const unresolved = await db
    .select()
    .from(incidents)
    .where(and(eq(incidents.projectId, projectId), ne(incidents.status, 'resolved')));
  const byKey = new Map(unresolved.map((i) => [conditionKey(i), i]));

  for (const [key, observation] of firing) {
    const current = byKey.get(key);
    if (current) {
      const refreshed = await refresh(db, current, observation);
      if (!refreshed) continue;
      summary.updated++;
      if (severityRank(refreshed.severity) > severityRank(current.severity)) {
        changes.push({
          kind: 'escalated',
          incident: refreshed,
          previousSeverity: current.severity,
        });
      }
      continue;
    }
    const recent = await recentlyResolved(db, projectId, observation, now, reopenWithinMs);
    if (recent) {
      changes.push({ kind: 'reopened', incident: await reopen(db, recent, observation, now) });
      summary.reopened++;
    } else {
      changes.push({ kind: 'opened', incident: await open(db, projectId, observation, now) });
      summary.opened++;
    }
  }

  const ruleIds = new Set(rules.map((r) => r.id));
  for (const incident of unresolved) {
    if (firing.has(conditionKey(incident))) continue;
    if (!ruleIds.has(incident.ruleId)) {
      changes.push({
        kind: 'resolved',
        incident: await resolve(db, incident, now, 'rule-removed'),
      });
      summary.resolved++;
      continue;
    }
    // Leave alone what cannot be observed now rather than calling it fixed.
    if (UNOBSERVED.has(incident.ruleType as Rule['type'])) continue;
    if (FROM_READINGS.has(incident.ruleType) && silentServers.has(incident.serverId ?? ''))
      continue;
    changes.push({ kind: 'resolved', incident: await resolve(db, incident, now, 'cleared') });
    summary.resolved++;
  }
  return { summary, changes };
}

async function open(
  db: Executor,
  projectId: string,
  o: Observation,
  now: Date,
): Promise<IncidentRow> {
  const [created] = await db
    .insert(incidents)
    .values({
      projectId,
      ruleId: o.ruleId,
      ruleType: o.ruleType,
      subject: o.subject,
      serverId: o.serverId,
      severity: o.severity,
      status: 'open',
      title: o.title,
      details: o.details,
      occurrences: 1,
      // When the condition was seen firing, which a late or backfilled reading puts in the past.
      openedAt: o.observedAt,
      lastSeenAt: o.observedAt,
    })
    .returning();
  if (!created) throw new Error('inserting an incident returned no row');
  await record(db, created.id, 'opened', now, { title: o.title, severity: o.severity });
  return created;
}

/** Counts a new sighting and follows changes in severity, title and details. */
async function refresh(
  db: Executor,
  incident: IncidentRow,
  o: Observation,
): Promise<IncidentRow | undefined> {
  const newer = o.observedAt > incident.lastSeenAt;
  const severityChanged = o.severity !== incident.severity;
  const described =
    o.title !== incident.title || canonical(o.details) !== canonical(incident.details);
  if (!newer && !severityChanged && !described) return undefined;

  const [updated] = await db
    .update(incidents)
    .set({
      severity: o.severity,
      title: o.title,
      details: o.details,
      ...(newer ? { occurrences: incident.occurrences + 1, lastSeenAt: o.observedAt } : {}),
    })
    .where(eq(incidents.id, incident.id))
    .returning();
  if (severityChanged) {
    await record(db, incident.id, 'severity_changed', o.observedAt, {
      from: incident.severity,
      to: o.severity,
    });
  }
  return updated;
}

/** JSON with sorted keys, since jsonb does not keep the order the details were written in. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}

async function recentlyResolved(
  db: Executor,
  projectId: string,
  o: Observation,
  now: Date,
  reopenWithinMs: number,
): Promise<IncidentRow | undefined> {
  const [found] = await db
    .select()
    .from(incidents)
    .where(
      and(
        eq(incidents.projectId, projectId),
        eq(incidents.ruleId, o.ruleId),
        eq(incidents.subject, o.subject),
        eq(incidents.status, 'resolved'),
        gte(incidents.resolvedAt, new Date(now.getTime() - reopenWithinMs)),
      ),
    )
    .orderBy(desc(incidents.resolvedAt))
    .limit(1);
  return found;
}

async function reopen(
  db: Executor,
  incident: IncidentRow,
  o: Observation,
  now: Date,
): Promise<IncidentRow> {
  const [updated] = await db
    .update(incidents)
    .set({
      status: 'open',
      severity: o.severity,
      title: o.title,
      details: o.details,
      occurrences: incident.occurrences + 1,
      lastSeenAt: o.observedAt,
      acknowledgedAt: null,
      acknowledgedBy: null,
      resolvedAt: null,
      resolvedBy: null,
      resolution: null,
      reopenCount: incident.reopenCount + 1,
    })
    .where(eq(incidents.id, incident.id))
    .returning();
  await record(db, incident.id, 'reopened', now, { resolvedAt: incident.resolvedAt });
  return updated ?? incident;
}

async function resolve(
  db: Executor,
  incident: IncidentRow,
  now: Date,
  resolution: 'cleared' | 'rule-removed',
): Promise<IncidentRow> {
  const [updated] = await db
    .update(incidents)
    .set({ status: 'resolved', resolvedAt: now, resolution })
    .where(eq(incidents.id, incident.id))
    .returning();
  await record(db, incident.id, 'resolved', now, { resolution });
  return updated ?? incident;
}

async function record(
  db: Executor,
  incidentId: number,
  type: string,
  occurredAt: Date,
  details: Record<string, unknown>,
  personId: string | null = null,
): Promise<void> {
  await db.insert(incidentEvents).values({ incidentId, type, occurredAt, personId, details });
}

export class IncidentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IncidentError';
  }
}

/** Someone is looking into the incident. It still resolves on its own when the problem clears. */
export async function acknowledgeIncident(
  db: Executor,
  id: number,
  personId: string,
  now: Date = new Date(),
): Promise<IncidentRow> {
  return db.transaction(async (tx) => {
    const incident = await lockIncident(tx, id);
    await requirePerson(tx, personId);
    if (incident.status !== 'open') {
      throw new IncidentError(
        `Incident ${id} is ${incident.status}; only open incidents can be acknowledged.`,
      );
    }
    const [updated] = await tx
      .update(incidents)
      .set({ status: 'acknowledged', acknowledgedAt: now, acknowledgedBy: personId })
      .where(eq(incidents.id, id))
      .returning();
    await record(tx, id, 'acknowledged', now, {}, personId);
    return updated ?? incident;
  });
}

/**
 * Resolves an incident by hand. If its rule still sees the problem, the next evaluation
 * reopens it.
 */
export async function resolveIncident(
  db: Executor,
  id: number,
  personId: string,
  note: string | undefined,
  now: Date = new Date(),
): Promise<IncidentRow> {
  return db.transaction(async (tx) => {
    const incident = await lockIncident(tx, id);
    await requirePerson(tx, personId);
    if (incident.status === 'resolved') {
      throw new IncidentError(`Incident ${id} is already resolved.`);
    }
    const [updated] = await tx
      .update(incidents)
      .set({ status: 'resolved', resolvedAt: now, resolvedBy: personId, resolution: 'manual' })
      .where(eq(incidents.id, id))
      .returning();
    await record(
      tx,
      id,
      'resolved',
      now,
      { resolution: 'manual', ...(note ? { note } : {}) },
      personId,
    );
    return updated ?? incident;
  });
}

async function lockIncident(db: Executor, id: number): Promise<IncidentRow> {
  const [incident] = await db.select().from(incidents).where(eq(incidents.id, id)).for('update');
  if (!incident) throw new IncidentError(`There is no incident ${id}.`);
  return incident;
}

async function requirePerson(db: Executor, personId: string): Promise<void> {
  const [person] = await db
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.id, personId), isNull(people.archivedAt)));
  if (!person) throw new IncidentError(`"${personId}" is not a person in the configuration.`);
}

export interface IncidentFilter {
  projectId?: string;
  /** Only incidents of these projects. */
  projectIds?: string[];
  /** Default: open and acknowledged. */
  statuses?: IncidentStatus[];
  limit?: number;
}

const SEVERITY_ORDER = sql`case ${incidents.severity} when 'critical' then 4 when 'high' then 3 when 'medium' then 2 else 1 end`;

/** Incidents of active projects, most severe and newest first. */
export async function listIncidents(
  db: Executor,
  filter: IncidentFilter = {},
): Promise<IncidentRow[]> {
  const rows = await db
    .select({ incident: incidents })
    .from(incidents)
    .innerJoin(projects, eq(projects.id, incidents.projectId))
    .where(
      and(
        isNull(projects.archivedAt),
        filter.projectId ? eq(incidents.projectId, filter.projectId) : undefined,
        filter.projectIds ? inArray(incidents.projectId, filter.projectIds) : undefined,
        inArray(incidents.status, filter.statuses ?? ['open', 'acknowledged']),
      ),
    )
    .orderBy(desc(SEVERITY_ORDER), desc(incidents.lastSeenAt), desc(incidents.id))
    .limit(filter.limit ?? 100);
  return rows.map((r) => r.incident);
}

export async function getIncident(
  db: Executor,
  id: number,
): Promise<{ incident: IncidentRow; timeline: IncidentEventRow[] } | undefined> {
  const [incident] = await db.select().from(incidents).where(eq(incidents.id, id));
  if (!incident) return undefined;
  const timeline = await db
    .select()
    .from(incidentEvents)
    .where(eq(incidentEvents.incidentId, id))
    .orderBy(incidentEvents.occurredAt, incidentEvents.id);
  return { incident, timeline };
}
