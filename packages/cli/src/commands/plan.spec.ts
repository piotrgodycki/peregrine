import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { loadConfig } from '@peregrine/config';
import { applySync, MIGRATIONS_FOLDER, schema } from '@peregrine/db';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type PlanDependencies, planCommand } from './plan.js';

const EXAMPLE = new URL('../../../../examples/config', import.meta.url).pathname;

let client: PGlite;
let root: string;
let deps: PlanDependencies;

beforeEach(async () => {
  client = new PGlite();
  const db = drizzle(client, { schema });
  deps = { openDatabase: () => ({ db, close: () => Promise.resolve() }) };
  root = await mkdtemp(join(tmpdir(), 'peregrine-plan-'));
  await cp(EXAMPLE, root, { recursive: true });
});

afterEach(async () => {
  await client.close();
  await rm(root, { recursive: true, force: true });
});

async function migrateAndApply() {
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  const { config } = await loadConfig(root);
  if (!config) throw new Error('example config should load');
  await applySync(db, config);
}

describe('peregrine config plan', () => {
  it('shows the changes a deploy would make', async () => {
    await migrateAndApply();
    const file = join(root, 'projects/shop-frontend/project.yaml');
    await writeFile(
      file,
      (await readFile(file, 'utf8')).replace('devops: [tomasz]', 'devops: [ola]'),
    );

    const { ok, output } = await planCommand(root, { databaseUrl: 'postgres://test' }, {}, deps);

    expect(ok).toBe(true);
    expect(output).toBe(
      [
        '+ owner  ola becomes devops of shop-frontend',
        '- owner  tomasz is no longer devops of shop-frontend',
        '',
        'Plan: 1 to add, 0 to change, 1 to archive or remove.',
      ].join('\n'),
    );
  });

  it('refuses to plan an invalid configuration', async () => {
    const file = join(root, 'people.yaml');
    await writeFile(file, (await readFile(file, 'utf8')).replace('id: anna', 'id: Anna'));

    const { ok, output } = await planCommand(root, { databaseUrl: 'postgres://test' }, {}, deps);

    expect(ok).toBe(false);
    expect(output).toContain('fix it before planning');
  });

  it('explains when the database has not been migrated', async () => {
    const { ok, output } = await planCommand(root, {}, { DATABASE_URL: 'postgres://test' }, deps);

    expect(ok).toBe(false);
    expect(output).toContain('has no Peregrine tables yet');
  });

  it('needs a database URL', async () => {
    const { ok, output } = await planCommand(root, {}, {}, deps);

    expect(ok).toBe(false);
    expect(output).toBe('✗ Pass --database-url or set DATABASE_URL.');
  });
});
