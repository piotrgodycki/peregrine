import type { LoadedConfig } from '@peregrine/config';
import {
  type Audience,
  audienceFor,
  type IncidentSnapshot,
  type OutgoingMessage,
  PermanentDeliveryError,
  renderIncidentMessage,
  teamsRecipient,
} from '@peregrine/notifications';
import { durationSeconds } from '@peregrine/schema';
import { and, asc, desc, eq, inArray, lte, sql } from 'drizzle-orm';
import type { Executor } from './database.js';
import type { IncidentChange, IncidentRow } from './incidents.js';
import { notifications } from './schema.js';
import { atLeast } from './severity.js';

export type NotificationRow = typeof notifications.$inferSelect;
export type NotificationStatus = 'pending' | 'sent' | 'failed';

/** Seconds to wait after the 1st, 2nd… failed attempt; after the last one the message fails. */
export const RETRY_DELAYS_SECONDS = [60, 300, 1800, 7200, 21_600] as const;

/**
 * Chat channels of the project: its Slack and Teams webhooks, named `slack:<project>` and
 * `teams:<project>` since each project has its own.
 */
export function chatChannelsFor(config: LoadedConfig, projectId: string): string[] {
  const project = config.projects.find((p) => p.id === projectId);
  return [
    ...(project?.project.notifications.slack ? [`slack:${projectId}`] : []),
    ...(project?.project.notifications.teams ? [`teams:${projectId}`] : []),
  ];
}

/**
 * Channels an incident goes to: the project's chat channels, and email when peregrine.yaml
 * configures it. A project with a chat channel gets email only as a fallback, for
 * incidents at or above `notifications.emailFallbackFrom`; one without gets every
 * message by email.
 */
export function channelsFor(config: LoadedConfig, projectId: string, severity: string): string[] {
  const chat = chatChannelsFor(config, projectId);
  const { emailFallbackFrom } = config.peregrine.notifications;
  const email =
    config.peregrine.channels.email !== undefined &&
    (chat.length === 0 || atLeast(severity, emailFallbackFrom));
  return [...(email ? ['email'] : []), ...chat];
}

/** Email addresses, or the chat form of each owner: a mention where the owner has an id. */
function addressesFor(channel: string, audience: Audience): { to: string[]; cc: string[] } {
  if (channel.startsWith('slack:')) {
    return {
      to: audience.to.map((r) => (r.slackUserId ? `<@${r.slackUserId}>` : r.name)),
      cc: [],
    };
  }
  if (channel.startsWith('teams:')) {
    return {
      to: audience.to.map((r) =>
        teamsRecipient({ name: r.name, ...(r.teamsUpn ? { upn: r.teamsUpn } : {}) }),
      ),
      cc: [],
    };
  }
  return { to: audience.to.map((r) => r.email), cc: audience.cc };
}

/**
 * Puts a message in the outbox for each incident change people should hear about, in
 * the caller's transaction. Returns how many were added.
 */
export async function enqueueNotifications(
  db: Executor,
  config: LoadedConfig,
  changes: IncidentChange[],
  now: Date,
): Promise<number> {
  if (changes.length === 0) return 0;
  const { minSeverity, cooldown } = config.peregrine.notifications;
  const cooldownMs = durationSeconds(cooldown) * 1000;

  let added = 0;
  for (const change of changes) {
    const { incident } = change;
    let channels = channelsFor(config, incident.projectId, incident.severity);
    const history = await db
      .select({
        kind: notifications.kind,
        channel: notifications.channel,
        createdAt: notifications.createdAt,
      })
      .from(notifications)
      .where(eq(notifications.incidentId, incident.id))
      .orderBy(desc(notifications.createdAt));

    if (change.kind === 'resolved') {
      // Only the channels that carried the problem hear that it is over.
      const told = new Set(history.filter((n) => n.kind !== 'resolved').map((n) => n.channel));
      const configured = [
        ...(config.peregrine.channels.email ? ['email'] : []),
        ...chatChannelsFor(config, incident.projectId),
      ];
      channels = configured.filter((channel) => told.has(channel));
    } else {
      if (!atLeast(incident.severity, minSeverity)) continue;
      const last = history[0];
      if (
        change.kind === 'reopened' &&
        last &&
        now.getTime() - last.createdAt.getTime() < cooldownMs
      ) {
        continue;
      }
    }

    if (channels.length === 0) continue;
    const audience = audienceFor(config, incident.projectId, incident.ruleId);
    if (audience.to.length === 0 && audience.cc.length === 0) continue;
    const content = renderIncidentMessage(
      change.kind,
      incidentSnapshot(config, incident, change.previousSeverity),
    );

    for (const channel of channels) {
      const { to, cc } = addressesFor(channel, audience);
      await db.insert(notifications).values({
        incidentId: incident.id,
        kind: change.kind,
        channel,
        recipients: to,
        cc,
        subject: content.subject,
        body: content.text,
        status: 'pending',
        nextAttemptAt: now,
        createdAt: now,
      });
      added++;
    }
  }
  return added;
}

/** What a message says about an incident. */
export function incidentSnapshot(
  config: LoadedConfig,
  incident: IncidentRow,
  previousSeverity?: string,
): IncidentSnapshot {
  const project = config.projects.find((p) => p.id === incident.projectId);
  return {
    id: incident.id,
    projectId: incident.projectId,
    projectName: project?.project.name ?? incident.projectId,
    serverId: incident.serverId,
    ruleId: incident.ruleId,
    severity: incident.severity,
    title: incident.title,
    details: incident.details as Record<string, unknown>,
    openedAt: incident.openedAt,
    lastSeenAt: incident.lastSeenAt,
    occurrences: incident.occurrences,
    ...(previousSeverity ? { previousSeverity } : {}),
    resolution: incident.resolution,
  };
}

export interface DeliveryResult {
  sent: number;
  failed: number;
  retrying: number;
}

/**
 * Delivers due messages one at a time. Each is locked while it is sent, so several
 * workers never send the same message; a failure schedules the next attempt.
 */
export async function deliverDueNotifications(
  db: Executor,
  send: (channel: string, message: OutgoingMessage) => Promise<void>,
  { now = () => new Date(), limit = 100 }: { now?: () => Date; limit?: number } = {},
): Promise<DeliveryResult> {
  const result: DeliveryResult = { sent: 0, failed: 0, retrying: 0 };
  for (let i = 0; i < limit; i++) {
    const outcome = await db.transaction(async (tx) => {
      const [due] = await tx
        .select()
        .from(notifications)
        .where(and(eq(notifications.status, 'pending'), lte(notifications.nextAttemptAt, now())))
        .orderBy(asc(notifications.nextAttemptAt), asc(notifications.id))
        .limit(1)
        .for('update', { skipLocked: true });
      if (!due) return undefined;

      const attempts = due.attempts + 1;
      try {
        await send(due.channel, {
          to: due.recipients,
          cc: due.cc,
          subject: due.subject,
          text: due.body,
        });
        await tx
          .update(notifications)
          .set({ status: 'sent', attempts, sentAt: now(), lastError: null })
          .where(eq(notifications.id, due.id));
        return 'sent' as const;
      } catch (error) {
        const delay =
          error instanceof PermanentDeliveryError ? undefined : RETRY_DELAYS_SECONDS[attempts - 1];
        await tx
          .update(notifications)
          .set({
            attempts,
            lastError: error instanceof Error ? error.message : String(error),
            ...(delay === undefined
              ? { status: 'failed' }
              : { nextAttemptAt: new Date(now().getTime() + delay * 1000) }),
          })
          .where(eq(notifications.id, due.id));
        return delay === undefined ? ('failed' as const) : ('retrying' as const);
      }
    });
    if (!outcome) break;
    result[outcome]++;
  }
  return result;
}

export interface NotificationFilter {
  statuses?: NotificationStatus[];
  incidentId?: number;
  limit?: number;
}

/** Newest first. */
export async function listNotifications(
  db: Executor,
  filter: NotificationFilter = {},
): Promise<NotificationRow[]> {
  return db
    .select()
    .from(notifications)
    .where(
      and(
        filter.statuses ? inArray(notifications.status, filter.statuses) : undefined,
        filter.incidentId ? eq(notifications.incidentId, filter.incidentId) : undefined,
      ),
    )
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(filter.limit ?? 50);
}

/** When the next pending message is due, so a worker can wake up for it. */
export async function nextNotificationDue(db: Executor): Promise<Date | undefined> {
  const [row] = await db
    .select({
      at: sql<Date>`min(${notifications.nextAttemptAt})`.mapWith(notifications.nextAttemptAt),
    })
    .from(notifications)
    .where(eq(notifications.status, 'pending'));
  return row?.at ?? undefined;
}
