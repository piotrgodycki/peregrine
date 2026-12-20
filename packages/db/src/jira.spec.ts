import { PGlite } from '@electric-sql/pglite';
import { type LoadedConfig, loadConfig } from '@peregrine/config';
import type { AdfDocument, JiraClient, NewIssue } from '@peregrine/jira';
import { parseReading } from '@peregrine/schema';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgentToken, verifyAgentToken } from './agent-tokens.js';
import { MIGRATIONS_FOLDER } from './database.js';
import { evaluateProject, getIncident, listIncidents } from './incidents.js';
import {
  applyJiraIssueEvent,
  deliverDueJiraActions,
  getJiraIssue,
  listJiraActions,
} from './jira.js';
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

/** A web-2 reading; checkout-queue-stopped (critical, devops) watches checkout-worker for 2m. */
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
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed));
  await storeReading(db, verified.agent, parsed.reading, at);
  return evaluateProject(db, cfg, PROJECT, at);
}

async function failFor(start: number, minutes: number, cfg?: LoadedConfig) {
  for (let m = start; m < start + minutes; m++) await report(minute(m), 'failed', cfg);
}

type Call =
  | { op: 'create'; issue: NewIssue }
  | { op: 'comment'; key: string; text: string }
  | { op: 'reopen'; key: string };

/** A Jira that numbers issues SHOP-1, SHOP-2… and fails while `down` is set. */
function fakeJira() {
  const calls: Call[] = [];
  const state = { down: false, next: 1 };
  const text = (doc: AdfDocument) =>
    doc.content
      .map((p) => p.content.map((n) => (n.type === 'text' ? n.text : '\n')).join(''))
      .join('\n\n');
  const guard = () => {
    if (state.down) throw new Error('Jira is down');
  };
  const jira: JiraClient = {
    createIssue(issue) {
      guard();
      calls.push({ op: 'create', issue });
      return Promise.resolve({ key: `${issue.projectKey}-${state.next++}` });
    },
    addComment(key, body) {
      guard();
      calls.push({ op: 'comment', key, text: text(body) });
      return Promise.resolve();
    },
    reopenIssue(key) {
      guard();
      calls.push({ op: 'reopen', key });
      return Promise.resolve(true);
    },
  };
  return { calls, jira, state };
}

const withRules = (severity: 'low' | 'critical'): LoadedConfig => {
  const rules = config.projects.find((p) => p.id === PROJECT)?.rules;
  if (!rules) throw new Error('shop-frontend has rules');
  return {
    ...config,
    projects: config.projects.map((p) =>
      p.id === PROJECT
        ? { ...p, rules: { ...rules, rules: rules.rules.map((r) => ({ ...r, severity })) } }
        : p,
    ),
  };
};

describe('enqueueJiraActions', () => {
  it('queues an issue in the project from project.yaml when an incident opens', async () => {
    const summary = await failFor(0, 3).then(() => listJiraActions(db));

    expect(summary).toMatchObject([
      {
        kind: 'create',
        status: 'pending',
        nextAttemptAt: minute(2),
        payload: {
          projectKey: 'SHOP',
          issueType: 'Bug',
          summary: '[CRITICAL] checkout-worker is failed on web-2',
          labels: ['peregrine'],
        },
      },
    ]);
    // tomasz, the devops owner the rule notifies, has no Jira account.
    expect(summary[0]?.payload).not.toHaveProperty('assigneeAccountId');
    expect((summary[0]?.payload as { description: string }).description).toContain(
      'Look at it: peregrine incidents show 1',
    );
  });

  it('assigns the issue to the first notified owner with a Jira account', async () => {
    const withAccount: LoadedConfig = {
      ...config,
      people: {
        ...config.people,
        people: config.people.people.map((p) =>
          p.id === 'tomasz' ? { ...p, jira: { accountId: 'tomasz-account' } } : p,
        ),
      },
    };
    await failFor(0, 3, withAccount);

    const [create] = await listJiraActions(db);
    expect(create?.payload).toMatchObject({ assigneeAccountId: 'tomasz-account' });
  });

  it('skips incidents below jira.minSeverity and projects without Jira', async () => {
    await failFor(0, 3, withRules('low'));
    const noJira: LoadedConfig = {
      ...config,
      peregrine: { ...config.peregrine, integrations: {} },
    };
    await report(minute(3), 'running', noJira);
    await failFor(10, 3, noJira);

    expect(await listIncidents(db)).toHaveLength(1);
    expect(await listJiraActions(db)).toEqual([]);
  });

  it('comments when the incident clears and reopens the issue when it comes back', async () => {
    const { calls, jira } = fakeJira();
    await failFor(0, 3);
    await deliverDueJiraActions(db, jira, { now: () => minute(3) });
    await report(minute(3), 'running');
    await failFor(4, 3);
    await deliverDueJiraActions(db, jira, { now: () => minute(7) });

    expect(calls.map((c) => [c.op, 'key' in c ? c.key : c.issue.summary])).toEqual([
      ['create', '[CRITICAL] checkout-worker is failed on web-2'],
      ['comment', 'SHOP-1'],
      ['reopen', 'SHOP-1'],
      ['comment', 'SHOP-1'],
    ]);
    const comments = calls.filter((c) => c.op === 'comment').map((c) => c.text);
    expect(comments[0]).toContain('was resolved');
    expect(comments[1]).toContain('came back after it was resolved');
  });
});

describe('deliverDueJiraActions', () => {
  it('creates the issue once and links it to the incident', async () => {
    const { calls, jira } = fakeJira();
    await failFor(0, 3);

    expect(await deliverDueJiraActions(db, jira, { now: () => minute(3) })).toEqual({
      done: 1,
      failed: 0,
      retrying: 0,
    });
    expect(await deliverDueJiraActions(db, jira, { now: () => minute(4) })).toEqual({
      done: 0,
      failed: 0,
      retrying: 0,
    });
    expect(calls).toHaveLength(1);
    const [incident] = await listIncidents(db);
    expect(await getJiraIssue(db, incident?.id ?? 0)).toMatchObject({ issueKey: 'SHOP-1' });
    const details = await getIncident(db, incident?.id ?? 0);
    expect(details?.timeline.map((e) => e.type)).toEqual(['opened', 'jira_issue_created']);
  });

  it('keeps a comment waiting until its issue exists', async () => {
    const { calls, jira, state } = fakeJira();
    await failFor(0, 3);
    await report(minute(3), 'running');
    state.down = true;

    expect(await deliverDueJiraActions(db, jira, { now: () => minute(3) })).toEqual({
      done: 0,
      failed: 0,
      retrying: 1,
    });
    state.down = false;
    // The comment is due, but the issue it belongs to is not created yet.
    expect(await deliverDueJiraActions(db, jira, { now: () => minute(3) })).toMatchObject({
      done: 0,
    });
    expect(await deliverDueJiraActions(db, jira, { now: () => minute(4) })).toMatchObject({
      done: 2,
    });
    expect(calls.map((c) => c.op)).toEqual(['create', 'comment']);
  });

  it('gives up on the comments of an issue that could not be created', async () => {
    const { jira, state } = fakeJira();
    await failFor(0, 3);
    await report(minute(3), 'running');
    state.down = true;
    let at = minute(3);
    for (const delay of [0, 60, 300, 1800, 7200, 21_600]) {
      at = new Date(at.getTime() + delay * 1000);
      await deliverDueJiraActions(db, jira, { now: () => at });
    }
    state.down = false;
    await deliverDueJiraActions(db, jira, { now: () => at });

    expect((await listJiraActions(db)).map((a) => [a.kind, a.status, a.lastError])).toEqual([
      ['comment', 'failed', 'the incident has no Jira issue; creating it failed'],
      ['create', 'failed', 'Jira is down'],
    ]);
  });
});

describe('a fix reported in Jira', () => {
  async function openWithIssue() {
    const { calls, jira } = fakeJira();
    await failFor(0, 3);
    await deliverDueJiraActions(db, jira, { now: () => minute(3) });
    return { calls, jira };
  }

  const done = {
    event: 'jira:issue_updated',
    issueKey: 'SHOP-1',
    statusCategory: 'done',
    actor: 'Tomasz Kowalski',
  };

  it('leaves the incident open until a reading confirms it', async () => {
    const { calls, jira } = await openWithIssue();

    expect(await applyJiraIssueEvent(db, done, minute(3))).toMatchObject({
      projectId: PROJECT,
      change: 'fix-reported',
    });
    expect(await listIncidents(db)).toHaveLength(1);

    await report(minute(4), 'running');
    await deliverDueJiraActions(db, jira, { now: () => minute(4) });

    expect(await listIncidents(db)).toEqual([]);
    expect(calls.map((c) => c.op)).toEqual(['create', 'comment']);
    const [resolved] = await listIncidents(db, { statuses: ['resolved'] });
    const details = await getIncident(db, resolved?.id ?? 0);
    expect(details?.timeline.map((e) => e.type)).toEqual([
      'opened',
      'jira_issue_created',
      'fix_reported',
      'resolved',
    ]);
  });

  it('reopens the issue when a later reading still sees the problem', async () => {
    const { calls, jira } = await openWithIssue();
    await applyJiraIssueEvent(db, done, minute(3));

    const summary = await report(minute(4), 'failed');
    expect(summary.jiraActions).toBe(1);
    // A second reading does not reopen it again.
    expect((await report(minute(5), 'failed')).jiraActions).toBe(0);
    await deliverDueJiraActions(db, jira, { now: () => minute(5) });

    expect(calls.map((c) => c.op)).toEqual(['create', 'reopen', 'comment']);
    const comment = calls[2];
    expect(comment?.op === 'comment' && comment.text).toContain(
      'Peregrine still sees this problem after the issue was marked done on 2026-12-19T12:03:00Z.',
    );
    const [incident] = await listIncidents(db);
    expect(await getJiraIssue(db, incident?.id ?? 0)).toMatchObject({ fixReportedAt: null });
  });

  it('forgets the report when the issue is moved back out of done', async () => {
    await openWithIssue();
    await applyJiraIssueEvent(db, done, minute(3));

    expect(
      await applyJiraIssueEvent(db, { ...done, statusCategory: 'indeterminate' }, minute(4)),
    ).toMatchObject({ change: 'fix-withdrawn' });
    expect((await report(minute(5), 'failed')).jiraActions).toBe(0);
  });

  it('ignores issues Peregrine did not create and repeated events', async () => {
    await openWithIssue();

    expect(await applyJiraIssueEvent(db, { ...done, issueKey: 'OTHER-9' })).toBeUndefined();
    await applyJiraIssueEvent(db, done, minute(3));
    expect(await applyJiraIssueEvent(db, done, minute(4))).toMatchObject({ change: 'none' });
  });
});
