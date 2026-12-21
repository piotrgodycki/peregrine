import 'reflect-metadata';
import { PGlite } from '@electric-sql/pglite';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  createAgentToken,
  type IssuedAgentToken,
  MIGRATIONS_FOLDER,
  revokeAgentToken,
  schema,
} from '@peregrine/db';
import { Simulation } from '@peregrine/simulator';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { loadEnv } from '../src/config/env.js';
import { loadValidConfig, syncConfig } from '../src/runtime/prepare.js';

const EXAMPLE = new URL('../../../examples/config', import.meta.url).pathname;
const silent = { log() {}, warn() {}, error() {} };

let app: NestFastifyApplication;
let client: PGlite;
let db: PgliteDatabase<typeof schema>;

async function start(overrides: Record<string, string> = {}) {
  const env = loadEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'fatal',
    DATABASE_URL: 'postgresql://peregrine:peregrine@localhost:5432/peregrine',
    REDIS_URL: 'redis://localhost:6379',
    JOBS_ENABLED: 'false',
    CONFIG_DIR: EXAMPLE,
    ...overrides,
  });
  client = new PGlite();
  db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  const config = await loadValidConfig(env.CONFIG_DIR, silent);
  await syncConfig(db, config, undefined, silent);
  app = await createApp(env, { db, config });
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
}

async function stop() {
  await app.close();
  await client.close();
}

function post(token: string | undefined, payload: unknown) {
  return app.inject({
    method: 'POST',
    url: '/v1/ingest',
    headers: token ? { authorization: `Bearer ${token}` } : {},
    payload: payload as object,
  });
}

function nodeSimulation(seed = 1) {
  return new Simulation({ profile: 'node', scenario: 'healthy', intervalSeconds: 60, seed });
}

describe('POST /v1/ingest', () => {
  let issued: IssuedAgentToken;

  beforeAll(() => start());
  afterAll(() => stop());
  beforeEach(async () => {
    issued = await createAgentToken(db, 'shop-frontend', 'web-1');
  });

  it('stores a reading from the simulator for the server the token belongs to', async () => {
    const reading = nodeSimulation().next();

    const response = await post(issued.token, reading);

    expect(response.statusCode).toBe(202);
    expect(response.json()).toMatchObject({
      status: 'accepted',
      readingId: reading.readingId,
      warnings: [],
    });
    const [row] = await db.select().from(schema.readings);
    expect(row).toMatchObject({
      projectId: 'shop-frontend',
      serverId: 'web-1',
      readingId: reading.readingId,
      agentName: 'peregrine-simulator',
    });
  });

  it('stores a reading whose logs carry NUL characters from a request', async () => {
    const reading = nodeSimulation(3).next();
    const at = reading.collectedAt;
    const log = { source: 'nginx', level: 'error', fingerprint: 'f\0', count: 1 };
    const logs = [{ ...log, message: 'GET /\0 \ud83d', firstSeenAt: at, lastSeenAt: at }];

    const response = await post(issued.token, { ...reading, logs });

    expect(response.statusCode).toBe(202);
  });

  it('answers a resent reading as a duplicate without storing it twice', async () => {
    const reading = nodeSimulation(2).next();

    const first = await post(issued.token, reading);
    const again = await post(issued.token, reading);

    expect(first.statusCode).toBe(202);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ status: 'duplicate', readingId: reading.readingId });
    expect(again.json<{ receivedAt: string }>().receivedAt).toBe(
      first.json<{ receivedAt: string }>().receivedAt,
    );
  });

  it('asks for a token', async () => {
    const response = await post(undefined, nodeSimulation().next());

    expect(response.statusCode).toBe(401);
    expect(response.headers['www-authenticate']).toBe('Bearer');
    expect(response.json()).toMatchObject({ error: 'missing_token' });
  });

  it('rejects unknown and revoked tokens', async () => {
    const unknown = await post(`pgr_${'x'.repeat(43)}`, nodeSimulation().next());
    await revokeAgentToken(db, issued.id);
    const revoked = await post(issued.token, nodeSimulation().next());

    expect(unknown.statusCode).toBe(401);
    expect(unknown.json()).toMatchObject({ error: 'invalid_token' });
    expect(revoked.statusCode).toBe(401);
    expect(revoked.json<{ message: string }>().message).toMatch(/revoked or rotated/);
  });

  it('tells an agent with an unsupported version which versions are accepted', async () => {
    const response = await post(issued.token, { ...nodeSimulation().next(), version: 2 });

    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({
      error: 'unsupported_version',
      supportedVersions: [1],
    });
  });

  it('lists invalid fields', async () => {
    const reading = nodeSimulation().next();
    const response = await post(issued.token, {
      ...reading,
      host: { ...reading.host, cpu: { cores: 0, load: [1, 1, 1] } },
    });

    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({
      error: 'invalid_reading',
      issues: [{ path: 'host.cpu.cores' }],
    });
  });

  it('rejects readings from a clock running ahead', async () => {
    const response = await post(issued.token, {
      ...nodeSimulation().next(),
      collectedAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    });

    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ error: 'collected_in_future' });
  });

  it('stores the reading under the token’s server but warns when the hostname differs', async () => {
    const other = await createAgentToken(db, 'shop-frontend', 'web-2');

    const response = await post(other.token, nodeSimulation(3).next());

    expect(response.statusCode).toBe(202);
    expect(response.json<{ warnings: string[] }>().warnings).toEqual([
      'host.hostname "shop-web-1.example.com" differs from "shop-web-2.example.com" configured for shop-frontend/web-2.',
    ]);
  });

  it('refuses malformed JSON', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/v1/ingest',
      headers: { authorization: `Bearer ${issued.token}`, 'content-type': 'application/json' },
      payload: '{"version": 1,',
    });

    expect(response.statusCode).toBe(400);
  });
});

describe('POST /v1/ingest limits', () => {
  beforeAll(() => start({ INGEST_RATE_LIMIT_PER_MINUTE: '2', INGEST_MAX_BODY_BYTES: '20000' }));
  afterAll(() => stop());

  it('limits readings per token and says when to retry', async () => {
    const { token } = await createAgentToken(db, 'corporate-site', 'publish-1');
    const other = await createAgentToken(db, 'corporate-site', 'publish-2');
    const sim = new Simulation({
      profile: 'aem',
      scenario: 'healthy',
      intervalSeconds: 60,
      seed: 5,
    });

    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await post(token, sim.next())).statusCode);
    const limited = await post(token, sim.next());
    const otherServer = await post(other.token, { ...sim.next(), host: sim.next().host });

    expect(statuses).toEqual([202, 202, 429]);
    expect(limited.json()).toMatchObject({ error: 'rate_limited' });
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect(otherServer.statusCode).toBe(202);
  });

  it('refuses a body over the size limit', async () => {
    const { token } = await createAgentToken(db, 'company-blog', 'web');
    const reading = new Simulation({
      profile: 'wordpress',
      scenario: 'healthy',
      intervalSeconds: 60,
      seed: 1,
    }).next();
    const huge = {
      ...reading,
      components: Array.from({ length: 500 }, (_, i) => ({
        ecosystem: 'npm',
        name: `package-${i}`,
        version: '1.0.0',
      })),
    };

    expect((await post(token, huge)).statusCode).toBe(413);
  });
});
