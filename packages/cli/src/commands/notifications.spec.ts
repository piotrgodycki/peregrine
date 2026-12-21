import { PGlite } from '@electric-sql/pglite';
import { type LoadedConfig, loadConfig } from '@peregrine/config';
import {
  applySync,
  createAgentToken,
  deliverDueNotifications,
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
import { notificationsListCommand } from './notifications.js';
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

describe('peregrine notifications', () => {
  it('shows a failed attempt and when it is tried again', async () => {
    await deliverDueNotifications(db, () => Promise.reject(new Error('connection refused')), {
      now: () => at(3),
    });

    const { ok, output } = await notificationsListCommand(opts, {}, deps);
    expect(ok).toBe(true);
    expect(output).toBe(
      [
        'ID  INCIDENT  KIND    CHANNEL              TO                                    STATUS   TRIES  CREATED               NOTE',
        '3   #1        opened  teams:shop-frontend  Tomasz Kowalski <tomasz@example.com>  pending  1      2026-12-19T12:02:00Z  next try 2026-12-19T12:04:00Z: connection refused',
        '2   #1        opened  slack:shop-frontend  <@U04TOMASZ01>                        pending  1      2026-12-19T12:02:00Z  next try 2026-12-19T12:04:00Z: connection refused',
        '1   #1        opened  email                tomasz@example.com                    pending  1      2026-12-19T12:02:00Z  next try 2026-12-19T12:04:00Z: connection refused',
      ].join('\n'),
    );
  });

  it('filters by status and incident', async () => {
    expect((await notificationsListCommand({ ...opts, status: ['sent'] }, {}, deps)).output).toBe(
      'No notifications.',
    );
    expect((await notificationsListCommand({ ...opts, incident: '#2' }, {}, deps)).output).toBe(
      'No notifications.',
    );
    expect(await notificationsListCommand({ ...opts, status: ['queued'] }, {}, deps)).toEqual({
      ok: false,
      output: '✗ --status takes pending, sent, failed.',
    });
  });
});
