import { PGlite } from '@electric-sql/pglite';
import { type LoadedConfig, loadConfig } from '@peregrine/config';
import {
  applySync,
  createAgentToken,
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
import {
  incidentsAckCommand,
  incidentsListCommand,
  incidentsResolveCommand,
  incidentsShowCommand,
} from './incidents.js';
import type { DatabaseDependencies } from './shared.js';

const EXAMPLE = new URL('../../../../examples/config', import.meta.url).pathname;
const NOW = new Date('2026-12-19T13:00:00Z');
const opts = { databaseUrl: 'postgres://test' };

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let config: LoadedConfig;
let deps: DatabaseDependencies;
let sequence = 0;

beforeEach(async () => {
  client = new PGlite();
  db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  const loaded = await loadConfig(EXAMPLE);
  if (!loaded.config) throw new Error('example config should load');
  config = loaded.config;
  await applySync(db, config);
  deps = { openDatabase: () => ({ db, close: () => Promise.resolve() }), now: () => NOW };

  // Eleven minutes of CPU above 75% on web-1 open shop-frontend's high-cpu incident.
  for (let minute = 0; minute <= 10; minute++) {
    await report(new Date(Date.parse('2026-12-19T12:00:00Z') + minute * 60_000), 97);
  }
});

afterEach(async () => {
  await client.close();
});

async function report(at: Date, cpu: number) {
  sequence++;
  const { token } = await createAgentToken(db, 'shop-frontend', 'web-1');
  const verified = await verifyAgentToken(db, token);
  if (!verified.ok) throw new Error('token rejected');
  const result = parseReading({
    version: 1,
    readingId: `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`,
    collectedAt: at.toISOString(),
    agent: { name: 'peregrine-agent', version: '0.1.0' },
    host: {
      hostname: 'x',
      os: { platform: 'linux' },
      uptimeSeconds: 1,
      cpu: { cores: 1, load: [0, 0, 0], usagePercent: cpu },
      memory: { totalBytes: 1, usedBytes: 0 },
    },
  });
  if (!result.ok) throw new Error(JSON.stringify(result));
  await storeReading(db, verified.agent, result.reading, at);
  await evaluateProject(db, config, 'shop-frontend', at);
}

describe('peregrine incidents list', () => {
  it('lists open incidents', async () => {
    const { ok, output } = await incidentsListCommand(undefined, opts, {}, deps);

    expect(ok).toBe(true);
    expect(output).toBe(
      [
        'ID  SEVERITY  STATUS  PROJECT        TITLE                        SEEN  LAST SEEN',
        '1   medium    open    shop-frontend  CPU at 97% (> 75%) on web-1  1×    2026-12-19T12:10:00Z',
      ].join('\n'),
    );
  });

  it('filters by status', async () => {
    const { output } = await incidentsListCommand(
      'shop-frontend',
      { ...opts, status: ['resolved'] },
      {},
      deps,
    );
    expect(output).toBe('No resolved incidents.');
    const all = await incidentsListCommand(
      undefined,
      { ...opts, status: ['all'], json: true },
      {},
      deps,
    );
    expect(JSON.parse(all.output)).toHaveLength(1);
  });

  it('rejects an unknown status', async () => {
    const { ok, output } = await incidentsListCommand(
      undefined,
      { ...opts, status: ['closed'] },
      {},
      deps,
    );
    expect(ok).toBe(false);
    expect(output).toBe('✗ --status takes open, acknowledged, resolved or all.');
  });
});

describe('peregrine incidents ack, resolve and show', () => {
  it('records who acknowledged and resolved, and shows the timeline', async () => {
    expect((await incidentsAckCommand('1', { ...opts, by: 'anna' }, {}, deps)).output).toBe(
      '✓ Incident 1 acknowledged by anna.',
    );
    const resolved = await incidentsResolveCommand(
      '#1',
      { ...opts, by: 'tomasz', note: 'scaled up' },
      {},
      deps,
    );
    expect(resolved.output).toContain('✓ Incident 1 resolved by tomasz.');

    const { ok, output } = await incidentsShowCommand('1', opts, {}, deps);
    expect(ok).toBe(true);
    expect(output).toBe(
      [
        '#1 CPU at 97% (> 75%) on web-1',
        '',
        'Severity:     medium',
        'Status:       resolved by tomasz',
        'Project:      shop-frontend / web-1',
        'Rule:         high-cpu (threshold)',
        'Opened:       2026-12-19T12:10:00Z',
        'Last seen:    2026-12-19T12:10:00Z (1× in total)',
        '',
        'Details:',
        '  value: 97',
        '  metric: cpu_percent',
        '  operator: >',
        '  threshold: 75',
        '',
        'Timeline:',
        '  2026-12-19T12:10:00Z  opened',
        '  2026-12-19T13:00:00Z  acknowledged by anna',
        '  2026-12-19T13:00:00Z  resolved by tomasz: scaled up',
      ].join('\n'),
    );
  });

  it('explains what went wrong', async () => {
    expect(await incidentsAckCommand('1', { ...opts, by: 'nobody' }, {}, deps)).toEqual({
      ok: false,
      output: '✗ "nobody" is not a person in the configuration.',
    });
    expect(await incidentsShowCommand('42', opts, {}, deps)).toEqual({
      ok: false,
      output: '✗ There is no incident 42.',
    });
    expect((await incidentsShowCommand('abc', opts, {}, deps)).output).toBe(
      '✗ The incident id is a number.',
    );
  });
});
