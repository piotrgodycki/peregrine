import { PGlite } from '@electric-sql/pglite';
import { type LoadedConfig, loadConfig } from '@peregrine/config';
import { parseReading } from '@peregrine/schema';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  aiUsageByMonth,
  ANALYSIS_LEASE_SECONDS,
  claimDueAnalysis,
  failAnalysisAttempt,
  finishAnalysis,
  getLatestAnalysis,
  logsAroundIncident,
  monthlySpendUsd,
  recordToolCall,
  requestAnalysis,
} from './ai.js';
import { createAgentToken, verifyAgentToken } from './agent-tokens.js';
import { MIGRATIONS_FOLDER } from './database.js';
import { evaluateProject, getIncident, listIncidents } from './incidents.js';
import { storeReading } from './readings.js';
import * as schema from './schema.js';
import { applySync } from './sync.js';

const EXAMPLE = new URL('../../../examples/config', import.meta.url).pathname;
const PROJECT = 'shop-frontend';

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let config: LoadedConfig;
let sequence = 0;

beforeEach(async () => {
  client = new PGlite();
  db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  const loaded = await loadConfig(EXAMPLE);
  if (!loaded.config) throw new Error('example configuration is invalid');
  config = loaded.config;
  await applySync(db, config);
});

afterEach(async () => {
  await client.close();
});

const minute = (m: number) => new Date(Date.parse('2026-12-19T12:00:00Z') + m * 60_000);

const LOG = {
  source: 'app',
  level: 'error' as const,
  fingerprint: 'payment-401',
  message: 'payment provider answered 401',
  count: 2,
  firstSeenAt: minute(0).toISOString(),
  lastSeenAt: minute(0).toISOString(),
};

/** A web-2 reading; checkout-queue-stopped (critical) watches checkout-worker for 2m. */
async function report(at: Date, worker: 'running' | 'failed', cfg: LoadedConfig = config) {
  sequence++;
  const { token } = await createAgentToken(db, PROJECT, 'web-2');
  const verified = await verifyAgentToken(db, token);
  if (!verified.ok) throw new Error('token rejected');
  const parsed = parseReading({
    version: 1,
    readingId: `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`,
    collectedAt: at.toISOString(),
    agent: { name: 'test', version: '0' },
    host: {
      hostname: 'x',
      os: { platform: 'linux' },
      uptimeSeconds: 1,
      cpu: { cores: 1, load: [0, 0, 0], usagePercent: 10 },
      memory: { totalBytes: 100, usedBytes: 10 },
    },
    processes: [{ name: 'checkout-worker', status: worker }],
    logs: worker === 'failed' ? [LOG] : [],
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed));
  await storeReading(db, verified.agent, parsed.reading, at);
  return evaluateProject(db, cfg, PROJECT, at);
}

async function failFor(start: number, minutes: number, cfg?: LoadedConfig) {
  let queued = 0;
  for (let m = start; m < start + minutes; m++) {
    queued += (await report(minute(m), 'failed', cfg)).aiAnalyses;
  }
  return queued;
}

async function openIncident() {
  await failFor(0, 3);
  const [incident] = await listIncidents(db);
  if (!incident) throw new Error('no incident');
  return incident;
}

const withProjectAi = (enabled: boolean): LoadedConfig => ({
  ...config,
  projects: config.projects.map((p) =>
    p.id === PROJECT ? { ...p, project: { ...p.project, ai: { enabled, tools: {} } } } : p,
  ),
});

describe('queueing analyses', () => {
  it('queues one analysis when a severe incident opens', async () => {
    expect(await failFor(0, 5)).toBe(1);

    const [incident] = await listIncidents(db);
    const latest = await getLatestAnalysis(db, incident?.id ?? 0);
    expect(latest?.analysis).toMatchObject({ trigger: 'opened', status: 'pending', attempts: 0 });
  });

  it('queues nothing when the project or the whole service has the analysis off', async () => {
    expect(await failFor(0, 3, withProjectAi(false))).toBe(0);

    const peregrine = { ...config.peregrine };
    delete peregrine.ai;
    expect(await failFor(3, 3, { ...config, peregrine })).toBe(0);
  });

  it('queues an analysis a person asks for, but not a second one while it waits', async () => {
    const incident = await openIncident();
    const claimed = await claimDueAnalysis(db, minute(3));
    await finishAnalysis(db, claimed?.analysis.id ?? 0, { status: 'done' }, minute(4));

    await expect(requestAnalysis(db, incident.id, minute(5))).resolves.toMatchObject({
      trigger: 'manual',
    });
    await expect(requestAnalysis(db, incident.id, minute(5))).rejects.toThrow(
      'already has an analysis waiting',
    );
    await expect(requestAnalysis(db, 999)).rejects.toThrow('There is no incident 999');
  });
});

describe('running analyses', () => {
  it('leases an analysis to one worker and hands it to another after the lease', async () => {
    await openIncident();

    const first = await claimDueAnalysis(db, minute(3));
    expect(first?.analysis.attempts).toBe(1);
    expect(first?.incident.ruleId).toBe('checkout-queue-stopped');
    expect(await claimDueAnalysis(db, minute(4))).toBeUndefined();

    const later = new Date(minute(3).getTime() + ANALYSIS_LEASE_SECONDS * 1000);
    expect((await claimDueAnalysis(db, later))?.analysis.attempts).toBe(2);
  });

  it('stores the result with its cost and tool calls and adds it to the timeline', async () => {
    const incident = await openIncident();
    const claimed = await claimDueAnalysis(db, minute(3));
    const id = claimed?.analysis.id ?? 0;

    await recordToolCall(db, id, {
      tool: 'sentry__find_issues',
      input: { query: 'payment' },
      ok: true,
      output: '1 issue',
      durationMs: 120,
      startedAt: minute(3),
    });
    await finishAnalysis(
      db,
      id,
      {
        status: 'done',
        model: 'claude-opus-5-5',
        usage: {
          inputTokens: 20_000,
          outputTokens: 2_000,
          cacheWriteTokens: 0,
          cacheReadTokens: 5_000,
        },
        costUsd: 0.121,
        analysis: { summary: 'The payment credential expired.', priority: 'P1' },
        masked: { email: 2 },
      },
      minute(4),
    );

    const latest = await getLatestAnalysis(db, incident.id);
    expect(latest?.analysis).toMatchObject({
      status: 'done',
      model: 'claude-opus-5-5',
      inputTokens: 20_000,
      cacheReadTokens: 5_000,
      costUsd: 0.121,
      analysis: { priority: 'P1' },
      masked: { email: 2 },
      finishedAt: minute(4),
    });
    expect(latest?.toolCalls).toMatchObject([{ tool: 'sentry__find_issues', ok: true }]);
    const timeline = (await getIncident(db, incident.id))?.timeline ?? [];
    expect(timeline.at(-1)).toMatchObject({
      type: 'ai_analysis',
      details: { analysisId: id, status: 'done', priority: 'P1', costUsd: 0.121 },
    });
    expect(await monthlySpendUsd(db, minute(5))).toBeCloseTo(0.121);
    expect(await monthlySpendUsd(db, new Date('2027-01-01T00:00:00Z'))).toBe(0);
    expect(await aiUsageByMonth(db)).toEqual([
      {
        month: '2026-12',
        analyses: 1,
        done: 1,
        inputTokens: 20_000,
        outputTokens: 2_000,
        costUsd: 0.121,
      },
    ]);
  });

  it('retries a failed attempt later and gives up after the last retry', async () => {
    await openIncident();
    let now = minute(3);
    const outcomes: string[] = [];
    for (;;) {
      const claimed = await claimDueAnalysis(db, now);
      if (!claimed) break;
      outcomes.push(await failAnalysisAttempt(db, claimed.analysis, 'API overloaded', 0.01, now));
      now = new Date(now.getTime() + 7 * 3600_000);
    }

    expect(outcomes).toEqual([
      'retrying',
      'retrying',
      'retrying',
      'retrying',
      'retrying',
      'failed',
    ]);
    const [incident] = await listIncidents(db);
    const latest = await getLatestAnalysis(db, incident?.id ?? 0);
    expect(latest?.analysis).toMatchObject({ status: 'failed', error: 'API overloaded' });
    expect(latest?.analysis.costUsd).toBeCloseTo(0.06);
  });
});

describe('logsAroundIncident', () => {
  it('collects the log groups of the incident server before it was last seen', async () => {
    const incident = await openIncident();
    await report(minute(40), 'running');

    const logs = await logsAroundIncident(db, incident, 30);

    expect(logs).toHaveLength(3);
    expect(logs[0]).toEqual({ serverId: 'web-2', logs: [LOG] });
  });
});
