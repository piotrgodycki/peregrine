import { PGlite } from '@electric-sql/pglite';
import { loadConfig } from '@peregrine/config';
import {
  applySync,
  createAgentToken,
  detectSilentAgents,
  MIGRATIONS_FOLDER,
  schema,
  storeReading,
  verifyAgentToken,
} from '@peregrine/db';
import { parseReading, type ReadingV1Input } from '@peregrine/schema';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  eventsCommand,
  formatDuration,
  inventoryFindCommand,
  inventoryListCommand,
  inventoryServersCommand,
} from './inventory.js';
import type { DatabaseDependencies } from './shared.js';

const EXAMPLE = new URL('../../../../examples/config', import.meta.url).pathname;
const NOW = new Date('2026-12-19T12:00:00Z');
const opts = { databaseUrl: 'postgres://test' };

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let deps: DatabaseDependencies;
let sequence = 0;

beforeEach(async () => {
  client = new PGlite();
  db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  const { config } = await loadConfig(EXAMPLE);
  if (!config) throw new Error('example config should load');
  await applySync(db, config);
  deps = { openDatabase: () => ({ db, close: () => Promise.resolve() }), now: () => NOW };

  await report('shop-frontend', 'web-1', '2026-12-19T11:00:00Z', [
    { ecosystem: 'npm', name: 'next', version: '15.1.0', location: '/srv/shop' },
  ]);
  await report('shop-frontend', 'web-1', '2026-12-19T11:30:00Z', [
    { ecosystem: 'npm', name: 'next', version: '15.5.7', location: '/srv/shop' },
  ]);
  await report('shop-frontend', 'web-2', '2026-12-19T11:00:00Z', [
    { ecosystem: 'npm', name: 'next', version: '14.1.0', location: '/srv/shop' },
  ]);
  await detectSilentAgents(db, () => 3000, NOW);
});

afterEach(async () => {
  await client.close();
});

async function report(
  projectId: string,
  serverId: string,
  collectedAt: string,
  components: ReadingV1Input['components'],
) {
  sequence++;
  const { token } = await createAgentToken(db, projectId, serverId);
  const verified = await verifyAgentToken(db, token);
  if (!verified.ok) throw new Error('token rejected');
  const result = parseReading({
    version: 1,
    readingId: `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`,
    collectedAt,
    agent: { name: 'peregrine-agent', version: '0.1.0' },
    host: {
      hostname: 'x',
      os: { platform: 'linux' },
      uptimeSeconds: 1,
      cpu: { cores: 1, load: [0, 0, 0] },
      memory: { totalBytes: 1, usedBytes: 1 },
    },
    components,
  });
  if (!result.ok) throw new Error(JSON.stringify(result));
  await storeReading(db, verified.agent, result.reading, new Date(collectedAt));
}

describe('peregrine inventory find', () => {
  it('lists the servers running a version below the one given', async () => {
    const { ok, output } = await inventoryFindCommand(
      'next',
      { ...opts, below: '15.2.0' },
      {},
      deps,
    );

    expect(ok).toBe(true);
    expect(output).toBe(
      [
        'SERVER               VERSION  ECOSYSTEM  LOCATION   LAST SEEN',
        'shop-frontend/web-2  14.1.0   npm        /srv/shop  2026-12-19T11:00:00Z',
        '',
        '1 server runs next below 15.2.0.',
      ].join('\n'),
    );
  });

  it('says so when nothing matches', async () => {
    const { output } = await inventoryFindCommand('next', { ...opts, below: '14.0.0' }, {}, deps);

    expect(output).toBe('No server runs next below 14.0.0.');
  });

  it('prints JSON for other tools', async () => {
    const { output } = await inventoryFindCommand('next', { ...opts, json: true }, {}, deps);

    expect(JSON.parse(output)).toHaveLength(2);
  });
});

describe('peregrine inventory list', () => {
  it('lists the components of a server', async () => {
    const { output } = await inventoryListCommand(
      'shop-frontend',
      { ...opts, server: 'web-1' },
      {},
      deps,
    );

    expect(output.split('\n')).toEqual([
      'SERVER               ECOSYSTEM  NAME  VERSION  LOCATION',
      'shop-frontend/web-1  npm        next  15.5.7   /srv/shop',
    ]);
  });
});

describe('peregrine inventory servers', () => {
  it('shows the state of every server', async () => {
    const { output } = await inventoryServersCommand('shop-frontend', opts, {}, deps);

    expect(output.split('\n')).toEqual([
      'SERVER                 STATUS     LAST READING          AGENT                  COMPONENTS',
      'shop-frontend/staging  never      -                     -                      0',
      'shop-frontend/web-1    reporting  2026-12-19T11:30:00Z  peregrine-agent 0.1.0  1',
      'shop-frontend/web-2    silent     2026-12-19T11:00:00Z  peregrine-agent 0.1.0  1',
    ]);
  });
});

describe('peregrine events', () => {
  it('describes events in one line each, newest first', async () => {
    const { output } = await eventsCommand('shop-frontend', { ...opts, since: '2h' }, {}, deps);

    expect(output.split('\n')).toEqual([
      'TIME                  SERVER               EVENT                      DETAILS',
      '2026-12-19T12:00:00Z  shop-frontend/web-2  agent.silent               no reading for 1h (threshold 50m)',
      '2026-12-19T11:30:00Z  shop-frontend/web-1  component.version_changed  npm next 15.1.0 → 15.5.7 (upgrade)',
      '2026-12-19T11:00:00Z  shop-frontend/web-2  agent.first_reading        1 components, 0 processes',
      '2026-12-19T11:00:00Z  shop-frontend/web-1  agent.first_reading        1 components, 0 processes',
    ]);
  });

  it('filters by type and rejects a malformed --since', async () => {
    const silent = await eventsCommand(
      undefined,
      { ...opts, type: ['agent.silent'], since: '1d' },
      {},
      deps,
    );
    const bad = await eventsCommand(undefined, { ...opts, since: 'yesterday' }, {}, deps);

    expect(silent.output.split('\n')).toHaveLength(2);
    expect(bad).toEqual({ ok: false, output: '✗ --since must be a duration like 30m, 24h or 7d.' });
  });
});

describe('formatDuration', () => {
  it('uses the largest unit that reads well', () => {
    expect([5, 59, 60, 900, 3600, 7500].map(formatDuration)).toEqual([
      '5s',
      '59s',
      '1m',
      '15m',
      '1h',
      '2h 5m',
    ]);
  });
});
