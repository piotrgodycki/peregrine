import { PGlite } from '@electric-sql/pglite';
import { type LoadedConfig, loadConfig } from '@peregrine/config';
import { parseReading, type ReadingV1Input } from '@peregrine/schema';
import { eq } from 'drizzle-orm';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgentToken, verifyAgentToken } from './agent-tokens.js';
import { MIGRATIONS_FOLDER } from './database.js';
import {
  acknowledgeIncident,
  evaluateProject,
  getIncident,
  IncidentError,
  listIncidents,
  resolveIncident,
} from './incidents.js';
import { storeReading } from './readings.js';
import * as schema from './schema.js';
import { detectSilentAgents } from './silence.js';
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

interface Sample {
  cpu?: number;
  worker?: 'running' | 'stopped' | 'failed';
}

/** A reading from a shop-frontend server; the example config watches CPU above 75%. */
async function report(serverId: string, at: string, { cpu = 20, worker = 'running' }: Sample = {}) {
  sequence++;
  const { token } = await createAgentToken(db, PROJECT, serverId);
  const verified = await verifyAgentToken(db, token);
  if (!verified.ok) throw new Error('token rejected');
  const input: ReadingV1Input = {
    version: 1,
    readingId: `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`,
    collectedAt: at,
    agent: { name: 'test', version: '0' },
    host: {
      hostname: 'x',
      os: { platform: 'linux' },
      uptimeSeconds: 1,
      cpu: { cores: 2, load: [0, 0, 0], usagePercent: cpu },
      memory: { totalBytes: 100, usedBytes: 50 },
      disks: [{ mount: '/', totalBytes: 100, usedBytes: 40 }],
    },
    processes: [{ name: 'checkout-worker', status: worker }],
  };
  const parsed = parseReading(input);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed));
  await storeReading(db, verified.agent, parsed.reading, new Date(at));
  return evaluateProject(db, config, PROJECT, new Date(at));
}

/** Readings every minute from `start`, for `minutes` minutes. */
async function reportEveryMinute(serverId: string, start: string, minutes: number, sample: Sample) {
  for (let i = 0; i < minutes; i++) {
    await report(serverId, new Date(new Date(start).getTime() + i * 60_000).toISOString(), sample);
  }
}

const timeline = async (id: number) =>
  (await getIncident(db, id))?.timeline.map((e) => e.type) ?? [];

describe('evaluateProject', () => {
  it('opens one incident once the threshold held for its `for`, however often it is seen', async () => {
    // high-cpu: > 75 for 10m (shop-frontend override of the default 85).
    await reportEveryMinute('web-1', '2026-12-19T12:00:00Z', 10, { cpu: 97 });
    expect(await listIncidents(db)).toEqual([]);

    await reportEveryMinute('web-1', '2026-12-19T12:10:00Z', 50, { cpu: 97 });

    const open = await listIncidents(db);
    expect(open).toMatchObject([
      {
        projectId: PROJECT,
        ruleId: 'high-cpu',
        subject: 'web-1',
        serverId: 'web-1',
        severity: 'medium',
        status: 'open',
        title: 'CPU at 97% (> 75%) on web-1',
        occurrences: 50,
        openedAt: new Date('2026-12-19T12:10:00Z'),
        lastSeenAt: new Date('2026-12-19T12:59:00Z'),
      },
    ]);
    expect(await timeline(open[0]?.id ?? 0)).toEqual(['opened']);
    // Evaluating again without a new reading changes nothing.
    expect(await evaluateProject(db, config, PROJECT, new Date('2026-12-19T13:00:00Z'))).toEqual({
      opened: 0,
      reopened: 0,
      updated: 0,
      resolved: 0,
      notifications: 0,
      jiraActions: 0,
      aiAnalyses: 0,
    });
  });

  it('resolves an incident when the problem clears and reopens it when it comes back', async () => {
    await reportEveryMinute('web-1', '2026-12-19T12:00:00Z', 11, { cpu: 97 });
    const [incident] = await listIncidents(db);
    if (!incident) throw new Error('expected an incident');

    expect(await report('web-1', '2026-12-19T12:11:00Z')).toMatchObject({ resolved: 1 });
    expect(await listIncidents(db)).toEqual([]);

    await reportEveryMinute('web-1', '2026-12-19T13:00:00Z', 11, { cpu: 97 });
    expect(await listIncidents(db)).toMatchObject([
      { id: incident.id, status: 'open', reopenCount: 1, occurrences: 2 },
    ]);
    expect(await timeline(incident.id)).toEqual(['opened', 'resolved', 'reopened']);
  });

  it('opens a new incident when the problem comes back after `reopenWithin`', async () => {
    await reportEveryMinute('web-1', '2026-12-19T12:00:00Z', 11, { cpu: 97 });
    await report('web-1', '2026-12-19T12:11:00Z');
    await reportEveryMinute('web-1', '2026-12-21T12:00:00Z', 11, { cpu: 97 });

    const all = await listIncidents(db, { statuses: ['open', 'resolved'] });
    expect(all.map((i) => [i.status, i.reopenCount])).toEqual([
      ['open', 0],
      ['resolved', 0],
    ]);
  });

  it('opens an incident for a silent agent, keeps its other incidents and resolves on the next reading', async () => {
    await reportEveryMinute('web-1', '2026-12-19T12:00:00Z', 11, { cpu: 97 });
    await detectSilentAgents(db, () => 15 * 60, new Date('2026-12-19T12:30:00Z'));
    await evaluateProject(db, config, PROJECT, new Date('2026-12-19T12:30:00Z'));

    expect((await listIncidents(db)).map((i) => [i.ruleId, i.severity, i.title])).toEqual([
      ['agent-silent', 'high', 'No readings from web-1'],
      ['high-cpu', 'medium', 'CPU at 97% (> 75%) on web-1'],
    ]);

    await report('web-1', '2026-12-19T12:31:00Z');
    expect(await listIncidents(db)).toEqual([]);
  });

  it('opens a critical incident for a watched process that stays down', async () => {
    // checkout-queue-stopped: process checkout-worker, for 2m (default), critical.
    await report('web-2', '2026-12-19T12:00:00Z', { worker: 'failed' });
    await report('web-2', '2026-12-19T12:01:00Z', { worker: 'failed' });
    expect(await listIncidents(db)).toEqual([]);
    await report('web-2', '2026-12-19T12:02:00Z', { worker: 'failed' });

    expect(await listIncidents(db)).toMatchObject([
      {
        ruleId: 'checkout-queue-stopped',
        subject: 'web-2:checkout-worker',
        severity: 'critical',
        title: 'checkout-worker is failed on web-2',
      },
    ]);
  });

  it('opens one incident per advisory across servers and resolves it with the last finding', async () => {
    await report('web-1', '2026-12-19T12:00:00Z');
    await db.insert(schema.advisories).values({
      id: 'GHSA-35jh-r3h4-6jhm',
      aliases: ['CVE-2021-23337'],
      summary: 'Command Injection in lodash',
      severity: 'high',
      cvssScore: 7.2,
      url: 'https://osv.dev/vulnerability/GHSA-35jh-r3h4-6jhm',
      modified: '2024-01-01T00:00:00Z',
      details: {},
      fetchedAt: new Date('2026-12-19T12:00:00Z'),
    });
    const finding = (serverId: string) => ({
      projectId: PROJECT,
      serverId,
      ecosystem: 'npm',
      name: 'lodash',
      location: '/srv/shop',
      version: '4.17.20',
      purl: 'pkg:npm/lodash@4.17.20',
      advisoryId: 'GHSA-35jh-r3h4-6jhm',
      severity: 'high',
      fixedVersions: ['4.17.21'],
      firstFoundAt: new Date('2026-12-19T12:00:00Z'),
      lastConfirmedAt: new Date('2026-12-19T12:00:00Z'),
    });
    await db.insert(schema.findings).values([finding('web-1'), finding('web-2')]);

    await evaluateProject(db, config, PROJECT, new Date('2026-12-19T12:01:00Z'));
    // known-vulnerability is overridden to critical for shop-frontend.
    expect(await listIncidents(db)).toMatchObject([
      {
        ruleId: 'known-vulnerability',
        subject: 'GHSA-35jh-r3h4-6jhm:lodash',
        serverId: null,
        severity: 'critical',
        title: 'lodash: CVE-2021-23337 Command Injection in lodash',
        details: {
          servers: [
            { serverId: 'web-1', versions: ['4.17.20'] },
            { serverId: 'web-2', versions: ['4.17.20'] },
          ],
        },
      },
    ]);

    const resolveFinding = (serverId: string) =>
      db
        .update(schema.findings)
        .set({ resolvedAt: new Date('2026-12-19T13:00:00Z'), resolution: 'upgraded' })
        .where(eq(schema.findings.serverId, serverId));
    await resolveFinding('web-1');
    await evaluateProject(db, config, PROJECT, new Date('2026-12-19T13:00:00Z'));
    expect((await listIncidents(db))[0]?.details).toMatchObject({
      servers: [{ serverId: 'web-2' }],
    });
    await resolveFinding('web-2');
    await evaluateProject(db, config, PROJECT, new Date('2026-12-19T13:00:00Z'));
    expect(await listIncidents(db)).toEqual([]);
  });

  it('resolves incidents of a rule removed from the configuration', async () => {
    await reportEveryMinute('web-1', '2026-12-19T12:00:00Z', 11, { cpu: 97 });
    const rules = config.rules;
    if (!rules) throw new Error('the example has default rules');
    const withoutCpu: LoadedConfig = {
      ...config,
      rules: { ...rules, rules: rules.rules.filter((r) => r.id !== 'high-cpu') },
    };

    expect(
      await evaluateProject(db, withoutCpu, PROJECT, new Date('2026-12-19T12:11:00Z')),
    ).toMatchObject({ resolved: 1 });
    const [incident] = await listIncidents(db, { statuses: ['resolved'] });
    expect(incident?.resolution).toBe('rule-removed');
  });
});

describe('acknowledging and resolving by hand', () => {
  async function openIncident() {
    await reportEveryMinute('web-1', '2026-12-19T12:00:00Z', 11, { cpu: 97 });
    const [incident] = await listIncidents(db);
    if (!incident) throw new Error('expected an incident');
    return incident;
  }

  it('records who acknowledged; the incident still resolves on its own', async () => {
    const incident = await openIncident();
    const acked = await acknowledgeIncident(
      db,
      incident.id,
      'anna',
      new Date('2026-12-19T12:12:00Z'),
    );
    expect(acked).toMatchObject({ status: 'acknowledged', acknowledgedBy: 'anna' });

    await report('web-1', '2026-12-19T12:13:00Z');
    const events = (await getIncident(db, incident.id))?.timeline ?? [];
    expect(events.map((e) => [e.type, e.personId])).toEqual([
      ['opened', null],
      ['acknowledged', 'anna'],
      ['resolved', null],
    ]);
  });

  it('reopens an incident resolved by hand while the problem goes on', async () => {
    const incident = await openIncident();
    await resolveIncident(
      db,
      incident.id,
      'tomasz',
      'restarted the app',
      new Date('2026-12-19T12:11:30Z'),
    );
    expect(await listIncidents(db)).toEqual([]);

    await report('web-1', '2026-12-19T12:12:00Z', { cpu: 97 });
    expect(await listIncidents(db)).toMatchObject([{ id: incident.id, reopenCount: 1 }]);
    const resolved = (await getIncident(db, incident.id))?.timeline.find(
      (e) => e.type === 'resolved',
    );
    expect(resolved).toMatchObject({
      personId: 'tomasz',
      details: { resolution: 'manual', note: 'restarted the app' },
    });
  });

  it('refuses unknown people and incidents in the wrong state', async () => {
    const incident = await openIncident();
    await expect(acknowledgeIncident(db, incident.id, 'nobody')).rejects.toThrow(
      new IncidentError('"nobody" is not a person in the configuration.'),
    );
    await expect(acknowledgeIncident(db, 999, 'anna')).rejects.toThrow('There is no incident 999.');
    await resolveIncident(db, incident.id, 'anna', undefined);
    await expect(resolveIncident(db, incident.id, 'anna', undefined)).rejects.toThrow(
      `Incident ${incident.id} is already resolved.`,
    );
    await expect(acknowledgeIncident(db, incident.id, 'anna')).rejects.toThrow(
      `Incident ${incident.id} is resolved; only open incidents can be acknowledged.`,
    );
  });
});
