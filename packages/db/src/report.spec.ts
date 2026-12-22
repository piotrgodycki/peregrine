import { PGlite } from '@electric-sql/pglite';
import { type LoadedConfig, loadConfig } from '@peregrine/config';
import { parseReading } from '@peregrine/schema';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { claimDueAnalysis, finishAnalysis } from './ai.js';
import { createAgentToken, verifyAgentToken } from './agent-tokens.js';
import { MIGRATIONS_FOLDER } from './database.js';
import { acknowledgeIncident, evaluateProject, listIncidents } from './incidents.js';
import { storeReading } from './readings.js';
import { listNotifications } from './notifications.js';
import { renderMonthlyReport } from './report-text.js';
import { buildMonthlyReport, monthRange, previousMonth, queueMonthlyReport } from './report.js';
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

const at = (iso: string) => new Date(iso);

/** A reading from a shop server with next at the given version and checkout-worker up or down. */
async function report(server: string, time: Date, worker: 'running' | 'failed', next = '15.1.0') {
  sequence++;
  const { token } = await createAgentToken(db, PROJECT, server);
  const verified = await verifyAgentToken(db, token);
  if (!verified.ok) throw new Error('token rejected');
  const parsed = parseReading({
    version: 1,
    readingId: `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`,
    collectedAt: time.toISOString(),
    agent: { name: 'test', version: '0' },
    host: {
      hostname: 'x',
      os: { platform: 'linux' },
      uptimeSeconds: 1,
      cpu: { cores: 1, load: [0, 0, 0], usagePercent: 10 },
      memory: { totalBytes: 100, usedBytes: 10 },
    },
    components: [{ ecosystem: 'npm', name: 'next', version: next, location: '/srv/shop' }],
    processes: [{ name: 'checkout-worker', status: worker }],
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed));
  await storeReading(db, verified.agent, parsed.reading, time);
  return evaluateProject(db, config, PROJECT, time);
}

describe('months', () => {
  it('reads a month and finds the previous one', () => {
    expect(monthRange('2026-12')).toEqual({
      from: at('2026-12-01T00:00:00Z'),
      to: at('2027-01-01T00:00:00Z'),
    });
    expect(() => monthRange('2026-13')).toThrow('"2026-13" is not a month; use YYYY-MM.');
    expect(previousMonth(at('2027-01-01T00:05:00Z'))).toBe('2026-12');
  });
});

describe('buildMonthlyReport', () => {
  it('counts incidents and reaction times, and lists outdated versions and AI costs', async () => {
    // checkout-queue-stopped (critical) opens after 2 minutes of a failed worker on web-2.
    for (let m = 0; m < 3; m++) {
      await report('web-2', at(`2026-12-10T10:0${m}:00Z`), 'failed', '15.1.0');
    }
    await report('web-1', at('2026-12-10T10:03:00Z'), 'running', '15.2.3');
    const [incident] = await listIncidents(db);
    await acknowledgeIncident(db, incident?.id ?? 0, 'tomasz', at('2026-12-10T10:32:00Z'));
    await report('web-2', at('2026-12-10T11:02:00Z'), 'running', '15.1.0');
    const claimed = await claimDueAnalysis(db, at('2026-12-10T10:03:00Z'));
    await finishAnalysis(
      db,
      claimed?.analysis.id ?? 0,
      { status: 'done', costUsd: 0.25 },
      at('2026-12-10T10:04:00Z'),
    );

    const result = await buildMonthlyReport(db, config, '2026-12');

    expect(result.organization).toBe('Example Agency');
    expect(result.totals).toEqual({
      opened: { critical: 1, high: 0, medium: 0, low: 0, total: 1 },
      resolved: 1,
      openAtEnd: 0,
      timeToAcknowledge: { count: 1, medianMinutes: 30, p90Minutes: 30 },
      timeToResolve: { count: 1, medianMinutes: 60, p90Minutes: 60 },
    });
    expect(result.projects.find((p) => p.id === PROJECT)?.opened.total).toBe(1);
    expect(result.projects.find((p) => p.id === 'company-blog')?.opened.total).toBe(0);
    expect(result.outdated).toEqual([
      {
        ecosystem: 'npm',
        name: 'next',
        newest: '15.2.3',
        behind: [{ projectId: PROJECT, serverId: 'web-2', version: '15.1.0' }],
      },
    ]);
    expect(result.costs).toEqual({
      ai: [{ month: '2026-12', analyses: 1, costUsd: 0.25 }],
      costIncidents: 0,
    });

    const november = await buildMonthlyReport(db, config, '2026-11');
    expect(november.totals.opened.total).toBe(0);
    expect(november.totals.timeToResolve).toEqual({
      count: 0,
      medianMinutes: null,
      p90Minutes: null,
    });
    expect(november.costs.ai).toEqual([]);
  });

  it('counts an incident still open when the month ended', async () => {
    for (let m = 0; m < 3; m++) await report('web-2', at(`2026-11-30T23:5${m}:00Z`), 'failed');

    const november = await buildMonthlyReport(db, config, '2026-11');
    const december = await buildMonthlyReport(db, config, '2026-12');

    expect(november.totals.openAtEnd).toBe(1);
    expect(december.totals.opened.total).toBe(0);
    expect(december.totals.openAtEnd).toBe(1);
  });
});

describe('the report email', () => {
  it('reads as a summary with a table per project', async () => {
    for (let m = 0; m < 3; m++) {
      await report('web-2', at(`2026-12-10T10:0${m}:00Z`), 'failed', '15.1.0');
    }
    await report('web-1', at('2026-12-10T10:03:00Z'), 'running', '15.2.3');

    const { subject, text } = renderMonthlyReport(await buildMonthlyReport(db, config, '2026-12'));

    expect(subject).toBe('[Peregrine] Monthly report: December 2026');
    expect(text).toContain(
      [
        'Incidents',
        '  Opened: 1 (1 critical, 0 high, 0 medium, 0 low)',
        '  Resolved: 0',
        '  Open at the end of the month: 1',
        '  Time to acknowledge: -',
        '  Time to resolve: -',
      ].join('\n'),
    );
    expect(text).toContain('  shop-frontend   1       0         1            -             -');
    expect(text).toContain('  next (npm): newest 15.2.3; behind: shop-frontend/web-2 15.1.0');
    expect(text).toContain('Vulnerabilities open now (0)\n  None.');
  });
});

describe('queueMonthlyReport', () => {
  it("queues last month's report once, early in the month, by email and to Discord", async () => {
    expect(await queueMonthlyReport(db, config, at('2027-01-05T00:00:00Z'))).toBeUndefined();
    expect(await queueMonthlyReport(db, config, at('2027-01-01T00:01:00Z'))).toBe('2026-12');
    expect(await queueMonthlyReport(db, config, at('2027-01-01T00:02:00Z'))).toBeUndefined();

    expect(await listNotifications(db)).toMatchObject([
      { kind: 'report', reportMonth: '2026-12', channel: 'discord:reports', recipients: [] },
      {
        kind: 'report',
        reportMonth: '2026-12',
        incidentId: null,
        channel: 'email',
        recipients: config.people.people
          .filter((p) => ['anna', 'tomasz'].includes(p.id))
          .map((p) => p.email),
        subject: '[Peregrine] Monthly report: December 2026',
        status: 'pending',
      },
    ]);
  });

  it('adds a channel configured later in the same days without repeating the others', async () => {
    const peregrine = { ...config.peregrine, reports: { recipients: ['anna'] } };
    await queueMonthlyReport(db, { ...config, peregrine }, at('2027-01-01T00:01:00Z'));
    expect(await queueMonthlyReport(db, config, at('2027-01-02T00:00:00Z'))).toBe('2026-12');
    expect((await listNotifications(db)).map((n) => n.channel).sort()).toEqual([
      'discord:reports',
      'email',
    ]);
  });

  it('queues nothing without recipients', async () => {
    const peregrine = { ...config.peregrine };
    delete peregrine.reports;
    expect(
      await queueMonthlyReport(db, { ...config, peregrine }, at('2027-01-01T00:01:00Z')),
    ).toBeUndefined();
  });
});
