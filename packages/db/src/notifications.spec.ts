import { PGlite } from '@electric-sql/pglite';
import { type LoadedConfig, loadConfig } from '@peregrine/config';
import { type OutgoingMessage, PermanentDeliveryError } from '@peregrine/notifications';
import { parseReading } from '@peregrine/schema';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgentToken, verifyAgentToken } from './agent-tokens.js';
import { MIGRATIONS_FOLDER } from './database.js';
import { evaluateProject, listIncidents, resolveIncident } from './incidents.js';
import {
  deliverDueNotifications,
  listNotifications,
  nextNotificationDue,
} from './notifications.js';
import { storeReading } from './readings.js';
import * as schema from './schema.js';
import { applySync } from './sync.js';

const EXAMPLE = new URL('../../../examples/config', import.meta.url).pathname;
const PROJECT = 'shop-frontend';

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
/** The example without chat channels: most tests look at email alone. */
let config: LoadedConfig;
/** shop-frontend also posts to Slack. */
let withSlack: LoadedConfig;
/** shop-frontend also posts to Discord. */
let withDiscord: LoadedConfig;
/** The example as it is: shop-frontend posts to Slack and Discord. */
let example: LoadedConfig;
let sequence = 0;

beforeEach(async () => {
  client = new PGlite();
  db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  const loaded = await loadConfig(EXAMPLE);
  if (!loaded.config) throw new Error('example configuration is invalid');
  example = loaded.config;
  const without = (channels: ('slack' | 'discord')[]): LoadedConfig => ({
    ...example,
    projects: example.projects.map((p) => ({
      ...p,
      project: {
        ...p.project,
        notifications: {
          ...p.project.notifications,
          ...Object.fromEntries(channels.map((c) => [c, undefined])),
        },
      },
    })),
  });
  config = without(['slack', 'discord']);
  withSlack = without(['discord']);
  withDiscord = without(['slack']);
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

describe('enqueueNotifications', () => {
  it('puts one message for the owners the rule notifies in the outbox when an incident opens', async () => {
    await failFor(0, 3);

    const outbox = await listNotifications(db);
    expect(outbox).toMatchObject([
      {
        kind: 'opened',
        channel: 'email',
        recipients: ['tomasz@example.com'],
        cc: [],
        status: 'pending',
        attempts: 0,
        nextAttemptAt: minute(2),
        subject: '[Peregrine] [CRITICAL] shop-frontend: checkout-worker is failed on web-2',
      },
    ]);
    expect(outbox[0]?.body).toContain('Look at it: peregrine incidents show 1');
  });

  it('tells the same people when it is resolved, and stays quiet while it lasts', async () => {
    await failFor(0, 10);
    await report(minute(10), 'running');

    expect((await listNotifications(db)).map((n) => [n.kind, n.recipients])).toEqual([
      ['resolved', ['tomasz@example.com']],
      ['opened', ['tomasz@example.com']],
    ]);
  });

  it('does not announce a reopened incident again within the cooldown', async () => {
    // cooldown: 1h in examples/config.
    await failFor(0, 3);
    await report(minute(3), 'running');
    await failFor(4, 3);
    expect((await listNotifications(db)).map((n) => n.kind)).toEqual(['resolved', 'opened']);

    await report(minute(7), 'running');
    await failFor(90, 3);
    expect((await listNotifications(db)).map((n) => n.kind)).toEqual([
      'reopened',
      'resolved',
      'resolved',
      'opened',
    ]);
  });

  it('skips incidents below notifications.minSeverity, and their resolution', async () => {
    const quiet: LoadedConfig = {
      ...config,
      peregrine: {
        ...config.peregrine,
        notifications: { ...config.peregrine.notifications, minSeverity: 'critical' },
      },
    };
    const rules = config.projects.find((p) => p.id === PROJECT)?.rules;
    if (!rules) throw new Error('shop-frontend has rules');
    const high: LoadedConfig = {
      ...quiet,
      projects: quiet.projects.map((p) =>
        p.id === PROJECT
          ? {
              ...p,
              rules: {
                ...rules,
                rules: rules.rules.map((r) => ({ ...r, severity: 'high' as const })),
              },
            }
          : p,
      ),
    };
    await failFor(0, 3, high);
    await report(minute(3), 'running', high);
    expect(await listIncidents(db, { statuses: ['resolved'] })).toHaveLength(1);
    expect(await listNotifications(db)).toEqual([]);
  });

  it('announces an escalation to a higher severity', async () => {
    const rules = config.projects.find((p) => p.id === PROJECT)?.rules;
    if (!rules) throw new Error('shop-frontend has rules');
    const withSeverity = (severity: 'medium' | 'critical'): LoadedConfig => ({
      ...config,
      projects: config.projects.map((p) =>
        p.id === PROJECT
          ? { ...p, rules: { ...rules, rules: rules.rules.map((r) => ({ ...r, severity })) } }
          : p,
      ),
    });
    await failFor(0, 3, withSeverity('medium'));
    await report(minute(3), 'failed', withSeverity('critical'));

    const [escalated] = await listNotifications(db);
    expect(escalated?.kind).toBe('escalated');
    expect(escalated?.subject).toContain('[NOW CRITICAL]');
    expect(escalated?.body).toContain('went from medium to critical');
  });

  it('sends nothing without a configured channel', async () => {
    const noEmail: LoadedConfig = { ...config, peregrine: { ...config.peregrine, channels: {} } };
    await failFor(0, 3, noEmail);
    expect(await listNotifications(db)).toEqual([]);
  });

  it('does not tell about an incident resolved by hand', async () => {
    await failFor(0, 3);
    const [incident] = await listIncidents(db);
    await resolveIncident(db, incident?.id ?? 0, 'anna', undefined, minute(3));
    expect((await listNotifications(db)).map((n) => n.kind)).toEqual(['opened']);
  });
});

describe('Slack', () => {
  it('posts to the project’s webhook with the owners’ mentions, besides the email', async () => {
    await failFor(0, 3, withSlack);

    expect(
      (await listNotifications(db)).map((n) => [n.channel, n.recipients, n.cc]).sort(),
    ).toEqual([
      ['email', ['tomasz@example.com'], []],
      ['slack:shop-frontend', ['<@U04TOMASZ01>'], []],
    ]);
  });

  it('names an owner without a Slack member ID instead of mentioning them', async () => {
    const noId: LoadedConfig = {
      ...withSlack,
      people: {
        ...withSlack.people,
        people: withSlack.people.people.map((p) =>
          p.id === 'tomasz' ? { ...p, slack: undefined } : p,
        ),
      },
    };
    await failFor(0, 3, noId);

    const slack = (await listNotifications(db)).find((n) => n.channel.startsWith('slack'));
    expect(slack?.recipients).toEqual(['Tomasz Kowalski']);
  });

  it('gives up at once when the channel says no retry can help', async () => {
    await failFor(0, 3, withSlack);
    const send = (channel: string) =>
      channel === 'email'
        ? Promise.resolve()
        : Promise.reject(new PermanentDeliveryError('Slack answered 404 no_service'));

    expect(await deliverDueNotifications(db, send, { now: () => minute(3) })).toEqual({
      sent: 1,
      failed: 1,
      retrying: 0,
    });
    expect(
      (await listNotifications(db)).find((n) => n.channel === 'slack:shop-frontend'),
    ).toMatchObject({ status: 'failed', attempts: 1, lastError: 'Slack answered 404 no_service' });
  });
});

describe('Discord', () => {
  it('posts to the project’s webhook with a mention of each owner, besides the email', async () => {
    await failFor(0, 3, withDiscord);

    expect(
      (await listNotifications(db)).map((n) => [n.channel, n.recipients, n.cc]).sort(),
    ).toEqual([
      ['discord:shop-frontend', ['<@80351110224678913>'], []],
      ['email', ['tomasz@example.com'], []],
    ]);
  });
});

describe('email as a fallback', () => {
  /** shop-frontend with every rule at the given severity. */
  function atSeverity(base: LoadedConfig, severity: 'high' | 'critical'): LoadedConfig {
    const rules = base.projects.find((p) => p.id === PROJECT)?.rules;
    if (!rules) throw new Error('shop-frontend has rules');
    return {
      ...base,
      projects: base.projects.map((p) =>
        p.id === PROJECT
          ? { ...p, rules: { ...rules, rules: rules.rules.map((r) => ({ ...r, severity })) } }
          : p,
      ),
    };
  }

  it('emails a project with chat channels only from notifications.emailFallbackFrom up', async () => {
    // emailFallbackFrom: critical in examples/config.
    await failFor(0, 3, atSeverity(example, 'high'));
    expect((await listNotifications(db)).map((n) => n.channel).sort()).toEqual([
      'discord:shop-frontend',
      'slack:shop-frontend',
    ]);
  });

  it('emails every incident of a project without chat channels', async () => {
    await failFor(0, 3, atSeverity(config, 'high'));
    expect((await listNotifications(db)).map((n) => n.channel)).toEqual(['email']);
  });

  it('announces the resolution only where the problem was announced', async () => {
    const high = atSeverity(withDiscord, 'high');
    await failFor(0, 3, high);
    await report(minute(3), 'running', high);
    expect((await listNotifications(db)).map((n) => [n.kind, n.channel])).toEqual([
      ['resolved', 'discord:shop-frontend'],
      ['opened', 'discord:shop-frontend'],
    ]);
  });
});

describe('deliverDueNotifications', () => {
  beforeEach(async () => {
    await failFor(0, 3);
  });

  it('sends due messages once and records it', async () => {
    const sent: OutgoingMessage[] = [];
    const send = (_channel: string, message: OutgoingMessage) => {
      sent.push(message);
      return Promise.resolve();
    };

    expect(await deliverDueNotifications(db, send, { now: () => minute(3) })).toEqual({
      sent: 1,
      failed: 0,
      retrying: 0,
    });
    expect(await deliverDueNotifications(db, send, { now: () => minute(4) })).toEqual({
      sent: 0,
      failed: 0,
      retrying: 0,
    });
    expect(sent).toMatchObject([{ to: ['tomasz@example.com'], cc: [] }]);
    expect(await listNotifications(db)).toMatchObject([
      { status: 'sent', attempts: 1, sentAt: minute(3), lastError: null },
    ]);
  });

  it('retries with backoff and gives up after the last attempt', async () => {
    const failing = () => Promise.reject(new Error('connection refused'));
    let at = minute(3);
    const deliver = () => deliverDueNotifications(db, failing, { now: () => at });

    expect(await deliver()).toMatchObject({ retrying: 1 });
    expect(await nextNotificationDue(db)).toEqual(minute(4));
    // Not due yet: nothing is tried.
    expect(await deliver()).toMatchObject({ retrying: 0 });

    for (const delay of [60, 300, 1800, 7200]) {
      at = new Date(at.getTime() + delay * 1000);
      expect(await deliver()).toMatchObject({ retrying: 1 });
    }
    at = new Date(at.getTime() + 21_600 * 1000);
    expect(await deliver()).toMatchObject({ failed: 1 });

    expect(await listNotifications(db)).toMatchObject([
      { status: 'failed', attempts: 6, lastError: 'connection refused' },
    ]);
    expect(await nextNotificationDue(db)).toBeUndefined();
  });
});
