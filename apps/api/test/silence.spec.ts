import 'reflect-metadata';
import { PGlite } from '@electric-sql/pglite';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createAgentToken, MIGRATIONS_FOLDER, schema } from '@peregrine/db';
import { Simulation } from '@peregrine/simulator';
import { eq } from 'drizzle-orm';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { loadEnv } from '../src/config/env.js';
import { SilenceMonitor } from '../src/inventory/silence-monitor.js';
import { loadValidConfig, syncConfig } from '../src/runtime/prepare.js';

const EXAMPLE = new URL('../../../examples/config', import.meta.url).pathname;
const silent = { log() {}, warn() {}, error() {} };

describe('silent agents', () => {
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

  it('are found after the heartbeat rule’s missingFor and resume with the next reading', async () => {
    const { token } = await createAgentToken(db, 'shop-frontend', 'web-1');
    const sim = new Simulation({
      profile: 'node',
      scenario: 'healthy',
      intervalSeconds: 60,
      seed: 3,
    });
    const send = () =>
      app.inject({
        method: 'POST',
        url: '/v1/ingest',
        headers: { authorization: `Bearer ${token}` },
        payload: sim.next(),
      });
    const monitor = app.get(SilenceMonitor);

    expect((await send()).statusCode).toBe(202);
    // examples/config: agent-silent has missingFor 15m.
    expect(await monitor.check(new Date(Date.now() + 14 * 60_000))).toEqual([]);
    expect(await monitor.check(new Date(Date.now() + 16 * 60_000))).toEqual([
      { projectId: 'shop-frontend', serverId: 'web-1' },
    ]);
    expect((await send()).statusCode).toBe(202);

    const types = (await db.select().from(schema.events).where(eq(schema.events.serverId, 'web-1')))
      .map((e) => e.type)
      .sort();
    expect(types).toEqual(['agent.first_reading', 'agent.resumed', 'agent.silent']);
  });
});
