import 'reflect-metadata';
import { createHmac } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  createAgentToken,
  getIncident,
  listIncidents,
  listJiraActions,
  MIGRATIONS_FOLDER,
  schema,
} from '@peregrine/db';
import type { JiraClient, NewIssue } from '@peregrine/jira';
import { type Scenario, Simulation } from '@peregrine/simulator';
import type { OsvClient } from '@peregrine/vulnerabilities';
import { Queue } from 'bullmq';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { loadEnv } from '../src/config/env.js';
import { loadValidConfig, syncConfig } from '../src/runtime/prepare.js';

// Needs a Redis server: `docker compose up -d redis` locally, a service container in CI.
const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
const EXAMPLE = new URL('../../../examples/config', import.meta.url).pathname;
const SECRET = 'webhook-secret-from-the-environment';
const silent = { log() {}, warn() {}, error() {} };

async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

type Call = { op: 'create'; issue: NewIssue } | { op: 'comment' | 'reopen'; key: string };

describe('Jira issues', () => {
  const prefix = `peregrine-test-${process.pid}-${Date.now()}`;
  const calls: Call[] = [];
  let issues = 0;
  let app: NestFastifyApplication;
  let client: PGlite;
  let db: PgliteDatabase<typeof schema>;

  const jira: JiraClient = {
    createIssue(issue) {
      calls.push({ op: 'create', issue });
      return Promise.resolve({ key: `${issue.projectKey}-${++issues}` });
    },
    addComment(key) {
      calls.push({ op: 'comment', key });
      return Promise.resolve();
    },
    reopenIssue(key) {
      calls.push({ op: 'reopen', key });
      return Promise.resolve(true);
    },
  };

  beforeAll(async () => {
    // The example's webhook secret is ${secret:JIRA_WEBHOOK_SECRET}.
    process.env.JIRA_WEBHOOK_SECRET = SECRET;
    const env = loadEnv({
      NODE_ENV: 'test',
      LOG_LEVEL: 'fatal',
      DATABASE_URL: 'postgresql://peregrine:peregrine@localhost:5432/peregrine',
      REDIS_URL,
      JOBS_PREFIX: prefix,
      CONFIG_DIR: EXAMPLE,
      AGENT_SILENCE_CHECK_SECONDS: '0',
    });
    client = new PGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
    const config = await loadValidConfig(env.CONFIG_DIR, silent);
    await syncConfig(db, config, undefined, silent);
    // The scheduled vulnerability scan also runs; it must not reach the real OSV.
    const osv: OsvClient = {
      queryBatch: (queries) => Promise.resolve(queries.map(() => [])),
      getAdvisory: (id) => Promise.reject(new Error(`no ${id}`)),
    };
    app = await createApp(env, { db, config, osv, jira });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
    for (const name of ['jira', 'notifications', 'vulnerabilities']) {
      const queue = new Queue(name, { connection: { url: REDIS_URL }, prefix });
      await queue.obliterate({ force: true });
      await queue.close();
    }
    await client.close();
    delete process.env.JIRA_WEBHOOK_SECRET;
  });

  beforeEach(() => {
    calls.length = 0;
  });

  let token: string | undefined;
  let seed = 10;
  async function send(scenario: Scenario, at: Date) {
    token ??= (await createAgentToken(db, 'shop-frontend', 'web-2')).token;
    const sim = new Simulation({
      profile: 'node',
      scenario,
      hostname: 'shop-web-2.example.com',
      intervalSeconds: 60,
      seed: seed++,
    });
    const response = await app.inject({
      method: 'POST',
      url: '/v1/ingest',
      headers: { authorization: `Bearer ${token}` },
      payload: sim.next(at),
    });
    expect(response.statusCode).toBe(202);
  }

  function webhook(payload: unknown, secret = SECRET) {
    const body = JSON.stringify(payload);
    return app.inject({
      method: 'POST',
      url: '/v1/integrations/jira/webhook',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`,
      },
      payload: body,
    });
  }

  const statusOf = (key: string, category: string) => ({
    webhookEvent: 'jira:issue_updated',
    user: { displayName: 'Tomasz Kowalski' },
    issue: { key, fields: { status: { statusCategory: { key: category } } } },
  });

  const allDone = () =>
    eventually(
      () => listJiraActions(db, { statuses: ['pending'] }),
      (rows) => rows.length === 0,
    );

  const base = Date.now() - 20 * 60_000;
  const at = (minute: number) => new Date(base + minute * 60_000);

  it('opens an issue, waits for a reading after Done, and resolves the incident', async () => {
    // checkout-queue-stopped: checkout-worker down for 2m, critical; SHOP takes medium and up.
    for (let m = 0; m < 3; m++) await send('outage', at(m));
    await allDone();
    expect(calls).toMatchObject([
      {
        op: 'create',
        issue: {
          projectKey: 'SHOP',
          issueType: 'Bug',
          summary: '[CRITICAL] checkout-worker is failed on web-2',
        },
      },
    ]);

    const rejected = await webhook(statusOf('SHOP-1', 'done'), 'wrong-secret');
    expect(rejected.statusCode).toBe(401);
    const response = await webhook(statusOf('SHOP-1', 'done'));
    expect(response.statusCode).toBe(202);
    expect(response.json()).toEqual({ status: 'accepted', change: 'fix-reported' });
    expect(await listIncidents(db, { projectId: 'shop-frontend' })).toHaveLength(1);

    await send('healthy', at(3));
    await allDone();
    const [resolved] = await listIncidents(db, { statuses: ['resolved'] });
    const details = await getIncident(db, resolved?.id ?? 0);
    expect(details?.timeline.map((e) => e.type)).toEqual([
      'opened',
      'jira_issue_created',
      'fix_reported',
      'resolved',
    ]);
    expect(calls.map((c) => c.op)).toEqual(['create', 'comment']);
  });

  it('reopens the issue when the problem is still there after Done', async () => {
    // Within reopenWithin, the problem coming back reopens the first test's incident.
    for (let m = 5; m < 8; m++) await send('outage', at(m));
    await allDone();
    expect(calls.map((c) => [c.op, 'key' in c ? c.key : ''])).toEqual([
      ['reopen', 'SHOP-1'],
      ['comment', 'SHOP-1'],
    ]);
    calls.length = 0;

    await webhook(statusOf('SHOP-1', 'done'));
    // Only a reading collected after the issue was marked done can refute the fix.
    await send('outage', new Date());
    await allDone();
    expect(calls.map((c) => c.op)).toEqual(['reopen', 'comment']);
  });

  it('ignores events about other issues and other payloads', async () => {
    expect((await webhook(statusOf('OTHER-1', 'done'))).json()).toEqual({ status: 'ignored' });
    expect((await webhook({ webhookEvent: 'comment_created' })).json()).toEqual({
      status: 'ignored',
    });
  });
});
