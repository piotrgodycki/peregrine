import { PGlite } from '@electric-sql/pglite';
import { loadConfig } from '@peregrine/config';
import { parseReading } from '@peregrine/schema';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAgentToken, verifyAgentToken } from './agent-tokens.js';
import { MIGRATIONS_FOLDER } from './database.js';
import { storeReading } from './readings.js';
import * as schema from './schema.js';
import { applySync } from './sync.js';
import { incidentTrend, serverLoad } from './trends.js';

const EXAMPLE = new URL('../../../examples/config', import.meta.url).pathname;
const at = (iso: string) => new Date(iso);
const ZONE = 'Europe/Warsaw';

let client: PGlite;
let db: PgliteDatabase<typeof schema>;

beforeAll(async () => {
  client = new PGlite();
  db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  const { config } = await loadConfig(EXAMPLE);
  if (!config) throw new Error('example configuration is invalid');
  await applySync(db, config);
});

afterAll(async () => {
  await client.close();
});

describe('incidentTrend', () => {
  let subject = 0;
  const incident = (projectId: string, severity: string, opened: string, resolved?: string) =>
    db.insert(schema.incidents).values({
      projectId,
      ruleId: 'r',
      ruleType: 'cost',
      subject: String(subject++),
      severity,
      status: resolved ? 'resolved' : 'open',
      title: 't',
      details: {},
      occurrences: 1,
      openedAt: at(opened),
      lastSeenAt: at(opened),
      resolvedAt: resolved ? at(resolved) : null,
    });

  it('counts opened and resolved incidents in the days of the time zone', async () => {
    // 23:30 UTC is the next day in Warsaw.
    await incident('shop-frontend', 'low', '2026-12-20T23:30:00Z', '2026-12-22T09:00:00Z');
    await incident('shop-frontend', 'critical', '2026-12-22T08:00:00Z');
    await incident('company-blog', 'critical', '2026-12-22T08:30:00Z');
    await incident('corporate-site', 'high', '2026-11-30T12:00:00Z', '2026-12-01T12:00:00Z');
    const now = at('2026-12-22T12:00:00Z');
    const projectIds = ['shop-frontend', 'corporate-site'];
    const base = { projectIds, groupBy: 'severity', timeZone: ZONE } as const;

    expect(await incidentTrend(db, { ...base, period: 'day', last: 3 }, now)).toEqual({
      periods: ['2026-12-20', '2026-12-21', '2026-12-22'],
      opened: [
        { group: 'critical', counts: [0, 0, 1] },
        { group: 'low', counts: [0, 1, 0] },
      ],
      resolved: [0, 0, 1],
    });
    expect(
      await incidentTrend(db, { ...base, period: 'week', last: 2, groupBy: 'project' }, now),
    ).toEqual({
      periods: ['2026-12-14', '2026-12-21'],
      opened: [{ group: 'shop-frontend', counts: [0, 2] }],
      resolved: [0, 1],
    });
    expect(await incidentTrend(db, { ...base, period: 'month', last: 2 }, now)).toMatchObject({
      periods: ['2026-11', '2026-12'],
      resolved: [0, 2],
    });
  });
});

describe('serverLoad', () => {
  it('averages the load by interval and takes the fullest disk', async () => {
    const { token } = await createAgentToken(db, 'shop-frontend', 'web-1');
    const verified = await verifyAgentToken(db, token);
    if (!verified.ok) throw new Error('token rejected');
    const send = async (index: number, time: string, usagePercent: number | undefined) => {
      const parsed = parseReading({
        version: 1,
        readingId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
        collectedAt: time,
        agent: { name: 'test', version: '0' },
        host: {
          hostname: 'x',
          os: { platform: 'linux' },
          uptimeSeconds: 1,
          cpu: { cores: 1, load: [0, 0, 0], usagePercent },
          memory: { totalBytes: 200, usedBytes: 50 },
          disks: [
            { mount: '/', totalBytes: 100, usedBytes: 40 },
            { mount: '/var', totalBytes: 100, usedBytes: 90 },
          ],
        },
      });
      if (!parsed.ok) throw new Error(JSON.stringify(parsed));
      await storeReading(db, verified.agent, parsed.reading, at(time));
    };
    await send(1, '2026-12-22T10:01:00Z', 10);
    await send(2, '2026-12-22T10:20:00Z', 20);
    await send(3, '2026-12-22T10:31:00Z', undefined);
    await send(4, '2026-12-20T10:00:00Z', 99);

    const now = at('2026-12-22T12:00:00Z');
    expect(await serverLoad(db, { projectId: 'shop-frontend', hours: 24 }, now)).toEqual({
      intervalMinutes: 30,
      servers: [
        {
          serverId: 'web-1',
          points: [
            { at: at('2026-12-22T10:00:00Z'), cpuPercent: 15, memoryPercent: 25, diskPercent: 90 },
            {
              at: at('2026-12-22T10:30:00Z'),
              cpuPercent: null,
              memoryPercent: 25,
              diskPercent: 90,
            },
          ],
        },
      ],
    });
    const other = { projectId: 'shop-frontend', serverId: 'web-2', hours: 24 };
    expect((await serverLoad(db, other, now)).servers).toEqual([]);
  });
});
