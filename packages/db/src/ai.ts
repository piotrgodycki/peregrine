import type { LoadedConfig } from '@peregrine/config';
import { and, asc, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import type { Executor } from './database.js';
import type { IncidentChange, IncidentRow } from './incidents.js';
import { RETRY_DELAYS_SECONDS } from './notifications.js';
import { aiAnalyses, aiToolCalls, incidentEvents, incidents, readings } from './schema.js';
import { atLeast } from './severity.js';

export type AiAnalysisRow = typeof aiAnalyses.$inferSelect;
export type AiToolCallRow = typeof aiToolCalls.$inferSelect;
export type AiAnalysisTrigger = 'opened' | 'reopened' | 'escalated' | 'manual';
/** Every status but `pending` is final. */
export type AiAnalysisStatus =
  'pending' | 'done' | 'budget' | 'refusal' | 'invalid-output' | 'skipped' | 'failed';

/** How long a worker holds an analysis before another may take it over. */
export const ANALYSIS_LEASE_SECONDS = 15 * 60;

export class AiAnalysisError extends Error {}

/** The AI settings when analyses are on for the project, otherwise undefined. */
export function aiSettingsFor(config: LoadedConfig, projectId: string) {
  const ai = config.peregrine.ai;
  const project = config.projects.find((p) => p.id === projectId);
  if (!ai || !project?.project.ai.enabled) return undefined;
  return ai;
}

/**
 * Queues an analysis, in the caller's transaction, for each incident that opened, came
 * back or got worse at or above `ai.minSeverity`, unless one is already waiting.
 * Returns how many were queued.
 */
export async function enqueueAnalyses(
  db: Executor,
  config: LoadedConfig,
  changes: IncidentChange[],
  now: Date,
): Promise<number> {
  let added = 0;
  for (const { kind, incident } of changes) {
    if (kind === 'resolved') continue;
    const ai = aiSettingsFor(config, incident.projectId);
    if (!ai || !atLeast(incident.severity, ai.minSeverity)) continue;
    if (await hasPending(db, incident.id)) continue;
    await insertAnalysis(db, incident.id, kind, now);
    added++;
  }
  return added;
}

/**
 * Queues an analysis that a person asked for, whatever the severity. If the analysis
 * is off for the project, the worker records it as skipped with the reason.
 */
export async function requestAnalysis(
  db: Executor,
  incidentId: number,
  now: Date = new Date(),
): Promise<AiAnalysisRow> {
  return db.transaction(async (tx) => {
    const [incident] = await tx
      .select()
      .from(incidents)
      .where(eq(incidents.id, incidentId))
      .for('update');
    if (!incident) throw new AiAnalysisError(`There is no incident ${incidentId}.`);
    if (await hasPending(tx, incidentId)) {
      throw new AiAnalysisError(`Incident ${incidentId} already has an analysis waiting.`);
    }
    return insertAnalysis(tx, incidentId, 'manual', now);
  });
}

async function hasPending(db: Executor, incidentId: number): Promise<boolean> {
  const [row] = await db
    .select({ id: aiAnalyses.id })
    .from(aiAnalyses)
    .where(and(eq(aiAnalyses.incidentId, incidentId), eq(aiAnalyses.status, 'pending')))
    .limit(1);
  return row !== undefined;
}

async function insertAnalysis(
  db: Executor,
  incidentId: number,
  trigger: AiAnalysisTrigger,
  now: Date,
): Promise<AiAnalysisRow> {
  const [row] = await db
    .insert(aiAnalyses)
    .values({ incidentId, trigger, status: 'pending', nextAttemptAt: now, createdAt: now })
    .returning();
  if (!row) throw new Error('insert returned no row');
  return row;
}

/**
 * Takes the next due analysis and leases it to the caller for `ANALYSIS_LEASE_SECONDS`:
 * if the worker dies, another one picks the analysis up after the lease.
 */
export async function claimDueAnalysis(
  db: Executor,
  now: Date = new Date(),
): Promise<{ analysis: AiAnalysisRow; incident: IncidentRow } | undefined> {
  return db.transaction(async (tx) => {
    const [due] = await tx
      .select()
      .from(aiAnalyses)
      .where(and(eq(aiAnalyses.status, 'pending'), lte(aiAnalyses.nextAttemptAt, now)))
      .orderBy(asc(aiAnalyses.nextAttemptAt), asc(aiAnalyses.id))
      .limit(1)
      .for('update', { skipLocked: true });
    if (!due) return undefined;
    const [analysis] = await tx
      .update(aiAnalyses)
      .set({
        attempts: due.attempts + 1,
        nextAttemptAt: new Date(now.getTime() + ANALYSIS_LEASE_SECONDS * 1000),
      })
      .where(eq(aiAnalyses.id, due.id))
      .returning();
    const [incident] = await tx.select().from(incidents).where(eq(incidents.id, due.incidentId));
    if (!analysis || !incident) throw new Error(`analysis ${due.id} lost its incident`);
    return { analysis, incident };
  });
}

/** Total cost of the analyses queued since the start of the month (UTC). */
export async function monthlySpendUsd(db: Executor, now: Date = new Date()): Promise<number> {
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const [row] = await db
    .select({ total: sql<number>`coalesce(sum(${aiAnalyses.costUsd}), 0)::float8` })
    .from(aiAnalyses)
    .where(gte(aiAnalyses.createdAt, monthStart));
  return row?.total ?? 0;
}

export interface FinishedAnalysis {
  status: Exclude<AiAnalysisStatus, 'pending' | 'failed'>;
  model?: string;
  usage?: {
    inputTokens: number;
    outputTokens: number;
    cacheWriteTokens: number;
    cacheReadTokens: number;
  };
  costUsd?: number;
  analysis?: { priority: string; summary: string } & Record<string, unknown>;
  masked?: Record<string, number>;
  /** Why the analysis ended without a result. */
  detail?: string;
}

/** Stores how an analysis ended and adds it to the incident's timeline. */
export async function finishAnalysis(
  db: Executor,
  id: number,
  result: FinishedAnalysis,
  now: Date = new Date(),
): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(aiAnalyses)
      .set({
        status: result.status,
        model: result.model ?? null,
        inputTokens: result.usage?.inputTokens ?? 0,
        outputTokens: result.usage?.outputTokens ?? 0,
        cacheWriteTokens: result.usage?.cacheWriteTokens ?? 0,
        cacheReadTokens: result.usage?.cacheReadTokens ?? 0,
        costUsd: result.costUsd ?? 0,
        analysis: result.analysis ?? null,
        masked: result.masked ?? {},
        error: result.detail ?? null,
        finishedAt: now,
      })
      .where(and(eq(aiAnalyses.id, id), eq(aiAnalyses.status, 'pending')))
      .returning();
    if (!row) return;
    await tx.insert(incidentEvents).values({
      incidentId: row.incidentId,
      type: 'ai_analysis',
      occurredAt: now,
      details: {
        analysisId: id,
        status: result.status,
        ...(result.analysis ? { priority: result.analysis.priority } : {}),
        costUsd: Math.round((result.costUsd ?? 0) * 10_000) / 10_000,
      },
    });
  });
}

/**
 * Records a failed attempt, such as an API outage. The analysis is tried again later,
 * and fails for good after the last retry. What it cost so far still counts.
 */
export async function failAnalysisAttempt(
  db: Executor,
  analysis: AiAnalysisRow,
  error: string,
  costUsd: number,
  now: Date = new Date(),
): Promise<'retrying' | 'failed'> {
  const delay = RETRY_DELAYS_SECONDS[analysis.attempts - 1];
  await db
    .update(aiAnalyses)
    .set({
      error,
      costUsd: sql`${aiAnalyses.costUsd} + ${costUsd}`,
      ...(delay === undefined
        ? { status: 'failed', finishedAt: now }
        : { nextAttemptAt: new Date(now.getTime() + delay * 1000) }),
    })
    .where(eq(aiAnalyses.id, analysis.id));
  return delay === undefined ? 'failed' : 'retrying';
}

export interface ToolCallInput {
  tool: string;
  input: Record<string, unknown>;
  ok: boolean;
  output: string;
  durationMs: number;
  startedAt: Date;
}

export async function recordToolCall(
  db: Executor,
  analysisId: number,
  call: ToolCallInput,
): Promise<void> {
  await db.insert(aiToolCalls).values({ analysisId, ...call });
}

/** The newest analysis of an incident with its tool calls. */
export async function getLatestAnalysis(
  db: Executor,
  incidentId: number,
): Promise<{ analysis: AiAnalysisRow; toolCalls: AiToolCallRow[] } | undefined> {
  const [analysis] = await db
    .select()
    .from(aiAnalyses)
    .where(eq(aiAnalyses.incidentId, incidentId))
    .orderBy(desc(aiAnalyses.id))
    .limit(1);
  if (!analysis) return undefined;
  const toolCalls = await db
    .select()
    .from(aiToolCalls)
    .where(eq(aiToolCalls.analysisId, analysis.id))
    .orderBy(asc(aiToolCalls.id));
  return { analysis, toolCalls };
}

export interface AiUsageMonth {
  /** `YYYY-MM`, UTC. */
  month: string;
  analyses: number;
  done: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

/** Analyses and their cost by month, newest first. */
export async function aiUsageByMonth(db: Executor, months = 6): Promise<AiUsageMonth[]> {
  const month = sql<string>`to_char(${aiAnalyses.createdAt} at time zone 'UTC', 'YYYY-MM')`;
  const rows = await db
    .select({
      month,
      analyses: sql<number>`count(*)::int`,
      done: sql<number>`(count(*) filter (where ${aiAnalyses.status} = 'done'))::int`,
      inputTokens: sql<number>`coalesce(sum(${aiAnalyses.inputTokens}), 0)::int`,
      outputTokens: sql<number>`coalesce(sum(${aiAnalyses.outputTokens}), 0)::int`,
      costUsd: sql<number>`coalesce(sum(${aiAnalyses.costUsd}), 0)::float8`,
    })
    .from(aiAnalyses)
    .groupBy(month)
    .orderBy(desc(month))
    .limit(months);
  return rows;
}

/** A log group as the agent reports it. */
export interface ReadingLogGroup {
  source: string;
  level: 'fatal' | 'error' | 'warn';
  fingerprint: string;
  message: string;
  count: number;
  firstSeenAt: string;
  lastSeenAt: string;
}

/**
 * Log groups from the readings of the incident's server (or of every server of the
 * project) in the `windowMinutes` before the incident was last seen.
 */
export async function logsAroundIncident(
  db: Executor,
  incident: IncidentRow,
  windowMinutes = 30,
): Promise<{ serverId: string; logs: ReadingLogGroup[] }[]> {
  const from = new Date(incident.lastSeenAt.getTime() - windowMinutes * 60_000);
  const rows = await db
    .select({
      serverId: readings.serverId,
      logs: sql<ReadingLogGroup[] | null>`${readings.payload} -> 'logs'`,
    })
    .from(readings)
    .where(
      and(
        eq(readings.projectId, incident.projectId),
        incident.serverId ? inArray(readings.serverId, [incident.serverId]) : undefined,
        gte(readings.collectedAt, from),
        lte(readings.collectedAt, incident.lastSeenAt),
      ),
    )
    .orderBy(asc(readings.collectedAt));
  return rows.map((r) => ({ serverId: r.serverId, logs: r.logs ?? [] }));
}
