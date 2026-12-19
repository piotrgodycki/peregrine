import 'reflect-metadata';
import { PGlite } from '@electric-sql/pglite';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createAgentToken, listIncidents, MIGRATIONS_FOLDER, schema } from '@peregrine/db';
import { Simulation } from '@peregrine/simulator';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { loadEnv } from '../src/config/env.js';
import { SilenceMonitor } from '../src/inventory/silence-monitor.js';
import { loadValidConfig, syncConfig } from '../src/runtime/prepare.js';

const EXAMPLE = new URL('../../../examples/config', import.meta.url).pathname;
const silent = { log() {}, warn() {}, error() {} };

describe('incidents from readings', () => {
  let app: NestFastifyApplication;
  let client: PGlite;
  let db: PgliteDatabase<typeof schema>;

  beforeAll(async () => {
    const env = loadEnv({
      NODE_ENV: 'test',
      LOG_LEVEL: 'fatal',
      DATABASE_URL: 'postgresql://peregrine:peregrine@localhost:5432/peregrine',
      REDIS_URL: 'redis://localhost:6379',
      JOBS_ENABLED: 'false',
      CONFIG_DIR: EXAMPLE,
      AGENT_SILENCE_CHECK_SECONDS: '0',
      INGEST_RATE_LIMIT_PER_MINUTE: '1000',
    });
    client = new PGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
    const config = await loadValidConfig(env.CONFIG_DIR, silent);
    await syncConfig(db, config, undefined, silent);
    app = await createApp(env, { db, config });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
    await client.close();
  });

  it('turns the same problem sent 50 times into one incident, and a silent agent into another', async () => {
    const { token } = await createAgentToken(db, 'shop-frontend', 'web-1');
    const sim = new Simulation({
      profile: 'node',
      scenario: 'healthy',
      intervalSeconds: 60,
      seed: 9,
    });
    const start = Date.now() - 70 * 60_000;
    const send = async (minute: number, cpu: number) => {
      const reading = sim.next(new Date(start + minute * 60_000));
      reading.host.cpu.usagePercent = cpu;
      const response = await app.inject({
        method: 'POST',
        url: '/v1/ingest',
        headers: { authorization: `Bearer ${token}` },
        payload: reading,
      });
      expect(response.statusCode).toBe(202);
    };

    // examples/config: high-cpu is > 75% for 10m in shop-frontend.
    for (let minute = 0; minute < 60; minute++) await send(minute, 97);

    expect(await listIncidents(db)).toMatchObject([
      { ruleId: 'high-cpu', serverId: 'web-1', status: 'open', occurrences: 50 },
    ]);

    // agent-silent: no reading for 15m.
    await app.get(SilenceMonitor).check(new Date(Date.now() + 20 * 60_000));
    expect((await listIncidents(db)).map((i) => i.ruleId).sort()).toEqual([
      'agent-silent',
      'high-cpu',
    ]);

    await send(61, 20);
    expect(await listIncidents(db)).toEqual([]);
  });
});
