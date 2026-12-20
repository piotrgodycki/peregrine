import type { LoadedConfig } from '@peregrine/config';
import { adfFromText, type JiraClient, type JiraIssueEvent } from '@peregrine/jira';
import { audienceFor, renderIncidentMessage } from '@peregrine/notifications';
import { and, asc, desc, eq, gt, inArray, isNotNull, lte, ne, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Executor } from './database.js';
import type { IncidentChange, IncidentRow } from './incidents.js';
import { incidentSnapshot, RETRY_DELAYS_SECONDS } from './notifications.js';
import { incidentEvents, incidents, jiraActions, jiraIssues } from './schema.js';
import { atLeast } from './severity.js';

export type JiraActionRow = typeof jiraActions.$inferSelect;
export type JiraIssueRow = typeof jiraIssues.$inferSelect;
export type JiraActionKind = 'create' | 'comment' | 'reopen';
export type JiraActionStatus = 'pending' | 'done' | 'failed';

/** Issue fields, kept as text until delivery turns the description into ADF. */
export interface CreateIssuePayload {
  projectKey: string;
  issueType: string;
  summary: string;
  description: string;
  labels: string[];
  assigneeAccountId?: string;
}

export interface CommentPayload {
  text: string;
}

const SIGNATURE = 'Peregrine. It comments here while the incident lasts.';

/** Jira refuses longer summaries. */
const MAX_SUMMARY = 255;

function jiraMapping(config: LoadedConfig, projectId: string) {
  if (!config.peregrine.integrations.jira) return undefined;
  return config.projects.find((p) => p.id === projectId)?.project.jira;
}

/**
 * Puts the Jira calls that incident changes need in the outbox, in the caller's
 * transaction: an issue for a new incident at or above the project's `jira.minSeverity`,
 * a comment when an incident escalates or clears, and a reopen when it comes back.
 * Returns how many were added.
 */
export async function enqueueJiraActions(
  db: Executor,
  config: LoadedConfig,
  changes: IncidentChange[],
  now: Date,
): Promise<number> {
  let added = 0;
  for (const change of changes) {
    const { incident } = change;
    const mapping = jiraMapping(config, incident.projectId);
    if (!mapping) continue;

    const tracked = await hasIssue(db, incident.id);
    const text = renderIncidentMessage(
      change.kind,
      incidentSnapshot(config, incident, change.previousSeverity),
      { signature: SIGNATURE },
    ).text;

    if (!tracked) {
      if (change.kind === 'resolved' || !atLeast(incident.severity, mapping.minSeverity)) continue;
      await insertAction(db, incident.id, 'create', newIssue(config, incident, mapping), now);
    } else if (change.kind === 'reopened') {
      await clearFixReport(db, incident.id);
      await insertAction(db, incident.id, 'reopen', { text }, now);
    } else if (change.kind !== 'opened') {
      await insertAction(db, incident.id, 'comment', { text }, now);
    } else {
      continue;
    }
    added++;
  }
  return added;
}

/**
 * Reopens the Jira issues that were marked done while a reading after that still saw
 * the problem. Returns how many.
 */
export async function reopenUnconfirmedFixes(
  db: Executor,
  config: LoadedConfig,
  projectId: string,
  now: Date,
): Promise<number> {
  if (!jiraMapping(config, projectId)) return 0;
  const unconfirmed = await db
    .select({ incident: incidents, issue: jiraIssues })
    .from(jiraIssues)
    .innerJoin(incidents, eq(incidents.id, jiraIssues.incidentId))
    .where(
      and(
        eq(incidents.projectId, projectId),
        ne(incidents.status, 'resolved'),
        isNotNull(jiraIssues.fixReportedAt),
        gt(incidents.lastSeenAt, jiraIssues.fixReportedAt),
      ),
    );

  for (const { incident, issue } of unconfirmed) {
    const reportedAt = issue.fixReportedAt ?? now;
    await clearFixReport(db, incident.id);
    await db.insert(incidentEvents).values({
      incidentId: incident.id,
      type: 'fix_not_confirmed',
      occurredAt: now,
      details: { issueKey: issue.issueKey, fixReportedAt: reportedAt.toISOString() },
    });
    await insertAction(
      db,
      incident.id,
      'reopen',
      {
        text: [
          `Peregrine still sees this problem after the issue was marked done on ${iso(reportedAt)}.`,
          renderIncidentMessage('opened', incidentSnapshot(config, incident), {
            signature: SIGNATURE,
          }).text,
        ].join('\n\n'),
      },
      now,
    );
  }
  return unconfirmed.length;
}

/** An issue exists, or one is on its way. */
async function hasIssue(db: Executor, incidentId: number): Promise<boolean> {
  const [issue] = await db
    .select({ key: jiraIssues.issueKey })
    .from(jiraIssues)
    .where(eq(jiraIssues.incidentId, incidentId));
  if (issue) return true;
  const [create] = await db
    .select({ id: jiraActions.id })
    .from(jiraActions)
    .where(
      and(
        eq(jiraActions.incidentId, incidentId),
        eq(jiraActions.kind, 'create'),
        ne(jiraActions.status, 'failed'),
      ),
    )
    .limit(1);
  return create !== undefined;
}

function newIssue(
  config: LoadedConfig,
  incident: IncidentRow,
  mapping: NonNullable<ReturnType<typeof jiraMapping>>,
): CreateIssuePayload {
  const issueType =
    incident.ruleType === 'vulnerability'
      ? mapping.issueTypes.security
      : incident.ruleType === 'cost'
        ? mapping.issueTypes.task
        : mapping.issueTypes.bug;
  const summary = `[${incident.severity.toUpperCase()}] ${incident.title}`;
  const assignee = assigneeFor(config, incident);
  return {
    projectKey: mapping.projectKey,
    issueType,
    summary: summary.length > MAX_SUMMARY ? `${summary.slice(0, MAX_SUMMARY - 1)}…` : summary,
    description: renderIncidentMessage('opened', incidentSnapshot(config, incident), {
      signature: SIGNATURE,
    }).text,
    labels: mapping.labels,
    ...(assignee ? { assigneeAccountId: assignee } : {}),
  };
}

/** The first owner the rule notifies who has a Jira account. */
function assigneeFor(config: LoadedConfig, incident: IncidentRow): string | undefined {
  const { to } = audienceFor(config, incident.projectId, incident.ruleId);
  for (const recipient of to) {
    const person = config.people.people.find((p) => p.id === recipient.personId);
    if (person?.jira) return person.jira.accountId;
  }
  return undefined;
}

async function insertAction(
  db: Executor,
  incidentId: number,
  kind: JiraActionKind,
  payload: CreateIssuePayload | CommentPayload,
  now: Date,
): Promise<void> {
  await db.insert(jiraActions).values({
    incidentId,
    kind,
    payload,
    status: 'pending',
    nextAttemptAt: now,
    createdAt: now,
  });
}

async function clearFixReport(db: Executor, incidentId: number): Promise<void> {
  await db
    .update(jiraIssues)
    .set({ fixReportedAt: null, fixReportedBy: null })
    .where(eq(jiraIssues.incidentId, incidentId));
}

export interface JiraDeliveryResult {
  done: number;
  failed: number;
  retrying: number;
}

class PermanentFailure extends Error {}

/**
 * Makes the due Jira calls one at a time, each incident's in the order they were
 * queued: a comment waits for the issue it belongs to. A failure schedules the next
 * attempt, like notifications.
 */
export async function deliverDueJiraActions(
  db: Executor,
  jira: JiraClient,
  { now = () => new Date(), limit = 100 }: { now?: () => Date; limit?: number } = {},
): Promise<JiraDeliveryResult> {
  const result: JiraDeliveryResult = { done: 0, failed: 0, retrying: 0 };
  const earlier = alias(jiraActions, 'earlier');

  for (let i = 0; i < limit; i++) {
    const outcome = await db.transaction(async (tx) => {
      const [due] = await tx
        .select()
        .from(jiraActions)
        .where(
          and(
            eq(jiraActions.status, 'pending'),
            lte(jiraActions.nextAttemptAt, now()),
            sql`not exists (${tx
              .select({ one: sql`1` })
              .from(earlier)
              .where(
                and(
                  eq(earlier.incidentId, jiraActions.incidentId),
                  sql`${earlier.id} < ${jiraActions.id}`,
                  eq(earlier.status, 'pending'),
                ),
              )})`,
          ),
        )
        .orderBy(asc(jiraActions.nextAttemptAt), asc(jiraActions.id))
        .limit(1)
        .for('update', { skipLocked: true });
      if (!due) return undefined;

      const attempts = due.attempts + 1;
      try {
        await perform(tx, jira, due, now());
        await tx
          .update(jiraActions)
          .set({ status: 'done', attempts, doneAt: now(), lastError: null })
          .where(eq(jiraActions.id, due.id));
        return 'done' as const;
      } catch (error) {
        const delay =
          error instanceof PermanentFailure ? undefined : RETRY_DELAYS_SECONDS[attempts - 1];
        await tx
          .update(jiraActions)
          .set({
            attempts,
            lastError: error instanceof Error ? error.message : String(error),
            ...(delay === undefined
              ? { status: 'failed' }
              : { nextAttemptAt: new Date(now().getTime() + delay * 1000) }),
          })
          .where(eq(jiraActions.id, due.id));
        return delay === undefined ? ('failed' as const) : ('retrying' as const);
      }
    });
    if (!outcome) break;
    result[outcome]++;
  }
  return result;
}

async function perform(
  db: Executor,
  jira: JiraClient,
  action: JiraActionRow,
  now: Date,
): Promise<void> {
  if (action.kind === 'create') {
    const payload = action.payload as CreateIssuePayload;
    const { key } = await jira.createIssue({
      ...payload,
      description: adfFromText(payload.description),
    });
    await db
      .insert(jiraIssues)
      .values({ incidentId: action.incidentId, issueKey: key, createdAt: now });
    await db.insert(incidentEvents).values({
      incidentId: action.incidentId,
      type: 'jira_issue_created',
      occurredAt: now,
      details: { issueKey: key },
    });
    return;
  }

  const [issue] = await db
    .select()
    .from(jiraIssues)
    .where(eq(jiraIssues.incidentId, action.incidentId));
  if (!issue) throw new PermanentFailure('the incident has no Jira issue; creating it failed');
  const { text } = action.payload as CommentPayload;
  if (action.kind === 'reopen') await jira.reopenIssue(issue.issueKey);
  await jira.addComment(issue.issueKey, adfFromText(text));
}

export interface JiraEventOutcome {
  incidentId: number;
  projectId: string;
  /** What the event changed: a fix reported, a fix report withdrawn, or nothing. */
  change: 'fix-reported' | 'fix-withdrawn' | 'none';
}

/**
 * Records what a Jira issue event says about its incident. Undefined when the issue is
 * not one of Peregrine's.
 */
export async function applyJiraIssueEvent(
  db: Executor,
  event: JiraIssueEvent,
  now: Date = new Date(),
): Promise<JiraEventOutcome | undefined> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ issue: jiraIssues, projectId: incidents.projectId, status: incidents.status })
      .from(jiraIssues)
      .innerJoin(incidents, eq(incidents.id, jiraIssues.incidentId))
      .where(eq(jiraIssues.issueKey, event.issueKey))
      .for('update');
    if (!row) return undefined;
    const { issue, projectId } = row;
    const outcome = (change: JiraEventOutcome['change']): JiraEventOutcome => ({
      incidentId: issue.incidentId,
      projectId,
      change,
    });

    const done = event.statusCategory === 'done';
    if (done && !issue.fixReportedAt && row.status !== 'resolved') {
      await tx
        .update(jiraIssues)
        .set({ fixReportedAt: now, fixReportedBy: event.actor ?? null })
        .where(eq(jiraIssues.incidentId, issue.incidentId));
      await tx.insert(incidentEvents).values({
        incidentId: issue.incidentId,
        type: 'fix_reported',
        occurredAt: now,
        details: { issueKey: issue.issueKey, ...(event.actor ? { by: event.actor } : {}) },
      });
      return outcome('fix-reported');
    }
    if (!done && event.statusCategory !== undefined && issue.fixReportedAt) {
      await clearFixReport(tx, issue.incidentId);
      await tx.insert(incidentEvents).values({
        incidentId: issue.incidentId,
        type: 'fix_withdrawn',
        occurredAt: now,
        details: { issueKey: issue.issueKey },
      });
      return outcome('fix-withdrawn');
    }
    return outcome('none');
  });
}

export async function getJiraIssue(
  db: Executor,
  incidentId: number,
): Promise<JiraIssueRow | undefined> {
  const [issue] = await db.select().from(jiraIssues).where(eq(jiraIssues.incidentId, incidentId));
  return issue;
}

export interface JiraActionFilter {
  statuses?: JiraActionStatus[];
  incidentId?: number;
  limit?: number;
}

/** Newest first. */
export async function listJiraActions(
  db: Executor,
  filter: JiraActionFilter = {},
): Promise<JiraActionRow[]> {
  return db
    .select()
    .from(jiraActions)
    .where(
      and(
        filter.statuses ? inArray(jiraActions.status, filter.statuses) : undefined,
        filter.incidentId ? eq(jiraActions.incidentId, filter.incidentId) : undefined,
      ),
    )
    .orderBy(desc(jiraActions.createdAt), desc(jiraActions.id))
    .limit(filter.limit ?? 50);
}

function iso(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}
