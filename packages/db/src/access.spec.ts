import { PGlite } from '@electric-sql/pglite';
import { type LoadedConfig, loadConfig } from '@peregrine/config';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { projectAccess } from './access.js';
import { MIGRATIONS_FOLDER } from './database.js';
import { formatPlan } from './format-plan.js';
import { listConfigDeployments, listProjectSummaries } from './panel.js';
import * as schema from './schema.js';
import { applySync } from './sync.js';

const EXAMPLE = new URL('../../../examples/config', import.meta.url).pathname;

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let config: LoadedConfig;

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

describe('projectAccess', () => {
  it('covers the projects a person owns or views, or all of them', async () => {
    // Anna owns shop-frontend and views corporate-site; Ola has access: all.
    expect(await projectAccess(db, 'anna')).toEqual({
      all: false,
      projectIds: ['corporate-site', 'shop-frontend'],
    });
    expect(await projectAccess(db, 'tomasz')).toEqual({
      all: false,
      projectIds: ['corporate-site', 'shop-frontend'],
    });
    expect(await projectAccess(db, 'ola')).toEqual({
      all: true,
      projectIds: ['company-blog', 'corporate-site', 'shop-frontend'],
    });
    expect(await projectAccess(db, 'nobody')).toEqual({ all: false, projectIds: [] });
  });

  it('follows the configuration when access is taken away', async () => {
    const { changes } = await applySync(db, {
      ...config,
      people: {
        ...config.people,
        people: config.people.people
          .filter((p) => p.id !== 'tomasz')
          .map((p) => ({ ...p, access: 'assigned' as const })),
      },
      projects: config.projects.map((p) => ({
        ...p,
        project: {
          ...p.project,
          viewers: [],
          owners: Object.fromEntries(
            Object.entries(p.project.owners).filter(([, ids]) => !ids.includes('tomasz')),
          ),
        },
      })),
    });

    expect(formatPlan(changes)).toContain('- viewer  anna is no longer a viewer of corporate-site');
    expect(formatPlan(changes)).toContain('access: "all" → "assigned"');
    expect((await projectAccess(db, 'anna')).projectIds).toEqual(['shop-frontend']);
    expect(await projectAccess(db, 'ola')).toEqual({
      all: false,
      projectIds: ['company-blog', 'corporate-site'],
    });
    expect((await projectAccess(db, 'tomasz')).projectIds).toEqual([]);
  });
});

describe('what the panel shows with limited access', () => {
  it('lists only the given projects, and none for an empty list', async () => {
    const ids = async (projectIds: string[]) =>
      (await listProjectSummaries(db, { projectIds })).map((p) => p.id);
    expect(await ids(['shop-frontend'])).toEqual(['shop-frontend']);
    expect(await ids([])).toEqual([]);
  });

  it('leaves changes of other projects and of people out of deployments', async () => {
    const access = { all: false, projectIds: ['shop-frontend'] };
    const [limited] = await listConfigDeployments(db, { access });
    const [full] = await listConfigDeployments(db, { access: { all: true, projectIds: [] } });

    expect(limited?.changes.map((c) => c.key.split('/')[0])).toEqual(
      Array.from({ length: limited?.changeCount ?? 0 }, () => 'shop-frontend'),
    );
    expect(limited?.changeCount).toBeGreaterThan(0);
    expect(limited?.changes.some((c) => c.entity === 'person')).toBe(false);
    expect(full?.changes.some((c) => c.entity === 'person')).toBe(true);
  });
});
