import 'reflect-metadata';
import { PGlite } from '@electric-sql/pglite';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { MIGRATIONS_FOLDER, schema } from '@peregrine/db';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { loadEnv } from '../src/config/env.js';
import { loadValidConfig, syncConfig } from '../src/runtime/prepare.js';

const EXAMPLE = new URL('../../../examples/config', import.meta.url).pathname;
const silent = { log() {}, warn() {}, error() {} };

describe('health endpoints', () => {
  let app: NestFastifyApplication;
  let client: PGlite;

  beforeAll(async () => {
    const env = loadEnv({
      NODE_ENV: 'test',
      LOG_LEVEL: 'error',
      DATABASE_URL: 'postgresql://peregrine:peregrine@localhost:5432/peregrine',
      REDIS_URL: 'redis://localhost:6379',
      JOBS_ENABLED: 'false',
      CONFIG_DIR: EXAMPLE,
    });
    client = new PGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
    const config = await loadValidConfig(env.CONFIG_DIR, silent);
    await syncConfig(db, config, 'abc123', silent);

    app = await createApp(env, { db, config });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
    await client.close();
  });

  it('GET /health reports the service as alive with the supported format versions', async () => {
    const response = await app.inject({ method: 'GET', url: '/health' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ status: 'ok', formats: { config: 1, ingest: 1 } });
  });

  it('GET /health/ready reports the database and the deployed configuration', async () => {
    const response = await app.inject({ method: 'GET', url: '/health/ready' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      status: 'ok',
      database: 'ok',
      projects: 3,
      configDeployment: { id: 1, commit: 'abc123' },
    });
  });
});

describe('startup', () => {
  it('refuses an invalid configuration with located errors', async () => {
    const broken = new URL('../../../examples', import.meta.url).pathname;

    await expect(loadValidConfig(broken, silent)).rejects.toThrow(
      /The configuration repository is invalid:\nperegrine.yaml {2}error {2}file is missing/,
    );
  });
});
