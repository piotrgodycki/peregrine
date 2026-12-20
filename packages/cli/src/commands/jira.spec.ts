import { PGlite } from '@electric-sql/pglite';
import { type LoadedConfig, loadConfig } from '@peregrine/config';
import {
  applySync,
  createAgentToken,
  applyJiraIssueEvent,
  deliverDueJiraActions,
  evaluateProject,
  MIGRATIONS_FOLDER,
  schema,
  storeReading,
  verifyAgentToken,
} from '@peregrine/db';
import { parseReading } from '@peregrine/schema';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { JiraClient } from '@peregrine/jira';
import { incidentsShowCommand } from './incidents.js';
import { jiraListCommand } from './jira.js';
import type { DatabaseDependencies } from './shared.js';

const EXAMPLE = new URL('../../../../examples/config', import.meta.url).pathname;
const opts = { databaseUrl: 'postgres://test' };
const at = (minute: number) => new Date(Date.parse('2026-12-19T12:00:00Z') + minute * 60_000);

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let config: LoadedConfig;
let deps: DatabaseDependencies;

beforeEach(async () => {
  client = new PGlite();
  db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  const loaded = await loadConfig(EXAMPLE);
  if (!loaded.config) throw new Error('example config should load');
  config = loaded.config;
  await applySync(db, config);
  deps = { openDatabase: () => ({ db, close: () => Promise.resolve() }), now: () => at(10) };

  // checkout-worker down on web-2 for 2 minutes opens a critical incident for devops.
  for (let minute = 0; minute < 3; minute++) {
    const { token } = await createAgentToken(db, 'shop-frontend', 'web-2');
    const verified = await verifyAgentToken(db, token);
    if (!verified.ok) throw new Error('token rejected');
    const parsed = parseReading({
      version: 1,
      readingId: `00000000-0000-4000-8000-00000000000${minute}`,
      collectedAt: at(minute).toISOString(),
      agent: { name: 'test', version: '0' },
      host: {
        hostname: 'x',
        os: { platform: 'linux' },
        uptimeSeconds: 1,
        cpu: { cores: 1, load: [0, 0, 0], usagePercent: 1 },
        memory: { totalBytes: 1, usedBytes: 0 },
      },
      processes: [{ name: 'checkout-worker', status: 'failed' }],
    });
    if (!parsed.ok) throw new Error(JSON.stringify(parsed));
    await storeReading(db, verified.agent, parsed.reading, at(minute));
    await evaluateProject(db, config, 'shop-frontend', at(minute));
  }
});

afterEach(async () => {
  await client.close();
});

const failing: JiraClient = {
  createIssue: () => Promise.reject(new Error('Jira answered 503')),
  addComment: () => Promise.resolve(),
  reopenIssue: () => Promise.resolve(false),
};
const working: JiraClient = {
  createIssue: () => Promise.resolve({ key: 'SHOP-7' }),
  addComment: () => Promise.resolve(),
  reopenIssue: () => Promise.resolve(false),
};

describe('peregrine jira', () => {
  it('shows a failed call and when it is tried again', async () => {
    await deliverDueJiraActions(db, failing, { now: () => at(3) });

    const { ok, output } = await jiraListCommand(opts, {}, deps);
    expect(ok).toBe(true);
    expect(output).toBe(
      [
        'ID  INCIDENT  ACTION          STATUS   TRIES  CREATED               NOTE',
        '1   #1        create in SHOP  pending  1      2026-12-19T12:02:00Z  next try 2026-12-19T12:04:00Z: Jira answered 503',
      ].join('\n'),
    );
  });

  it('filters by status', async () => {
    expect((await jiraListCommand({ ...opts, status: ['done'] }, {}, deps)).output).toBe(
      'No Jira calls.',
    );
    expect(await jiraListCommand({ ...opts, status: ['sent'] }, {}, deps)).toEqual({
      ok: false,
      output: '✗ --status takes pending, done, failed.',
    });
  });
});

describe('peregrine incidents show', () => {
  it('shows the Jira issue and a fix waiting for a reading', async () => {
    await deliverDueJiraActions(db, working, { now: () => at(3) });
    await applyJiraIssueEvent(
      db,
      { event: 'jira:issue_updated', issueKey: 'SHOP-7', statusCategory: 'done', actor: 'Tomasz' },
      at(4),
    );

    const { output } = await incidentsShowCommand('1', opts, {}, deps);
    expect(output).toContain(
      'Jira:         SHOP-7 (marked done 2026-12-19T12:04:00Z by Tomasz, waiting for a reading)',
    );
    expect(output).toContain('2026-12-19T12:03:00Z  jira_issue_created: SHOP-7');
    expect(output).toContain('2026-12-19T12:04:00Z  fix_reported: SHOP-7');
  });
});
