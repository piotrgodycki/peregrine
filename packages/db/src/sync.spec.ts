import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { type LoadedConfig, loadConfig } from '@peregrine/config';
import { eq } from 'drizzle-orm';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MIGRATIONS_FOLDER, type Schema } from './database.js';
import { formatPlan } from './format-plan.js';
import * as schema from './schema.js';
import { applySync, planSync } from './sync.js';

const EXAMPLE = new URL('../../../examples/config', import.meta.url).pathname;

let client: PGlite;
let db: PgliteDatabase<Schema>;
let root: string;

beforeEach(async () => {
  client = new PGlite();
  db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  root = await mkdtemp(join(tmpdir(), 'peregrine-sync-'));
  await cp(EXAMPLE, root, { recursive: true });
});

afterEach(async () => {
  await client.close();
  await rm(root, { recursive: true, force: true });
});

async function load(): Promise<LoadedConfig> {
  const { config, issues } = await loadConfig(root);
  if (!config) throw new Error(issues.map((i) => i.message).join('\n'));
  return config;
}

async function edit(file: string, change: (text: string) => string) {
  const path = join(root, file);
  await writeFile(path, change(await readFile(path, 'utf8')));
}

describe('planSync', () => {
  it('creates everything on an empty database', async () => {
    const changes = await planSync(db, await load());

    const count = (entity: string) => changes.filter((c) => c.entity === entity).length;
    expect(changes.every((c) => c.action === 'create' || c.action === 'add')).toBe(true);
    expect({
      person: count('person'),
      project: count('project'),
      server: count('server'),
      owner: count('owner'),
    }).toEqual({ person: 3, project: 3, server: 8, owner: 5 });
  });

  it('reports nothing once the database matches the configuration', async () => {
    const config = await load();
    await applySync(db, config);

    expect(await planSync(db, config)).toEqual([]);
  });

  it('does not write anything', async () => {
    await planSync(db, await load());

    expect(await db.select().from(schema.projects)).toEqual([]);
  });
});

describe('applySync', () => {
  it('writes people, projects, servers and owners', async () => {
    await applySync(db, await load(), { commit: 'abc123' });

    const shopServers = await db
      .select()
      .from(schema.servers)
      .where(eq(schema.servers.projectId, 'shop-frontend'));
    expect(shopServers.map((s) => s.id).sort()).toEqual(['staging', 'web-1', 'web-2']);

    const owners = await db.select().from(schema.projectOwners);
    expect(owners.map((o) => `${o.projectId}/${o.role}/${o.personId}`).sort()).toEqual([
      'company-blog/backend/ola',
      'corporate-site/backend/ola',
      'corporate-site/devops/tomasz',
      'shop-frontend/devops/tomasz',
      'shop-frontend/frontend/anna',
    ]);

    const [deployment] = await db.select().from(schema.configDeployments);
    expect(deployment).toMatchObject({ commit: 'abc123', changeCount: 20 });
  });

  it('updates changed fields and lists them in the plan', async () => {
    await applySync(db, await load());
    await edit('projects/shop-frontend/project.yaml', (t) =>
      t.replace('hostname: shop-web-2.example.com', 'hostname: shop-web-2b.example.com'),
    );

    const config = await load();
    expect(await planSync(db, config)).toEqual([
      {
        action: 'update',
        entity: 'server',
        key: 'shop-frontend/web-2',
        fields: [
          { field: 'hostname', from: 'shop-web-2.example.com', to: 'shop-web-2b.example.com' },
        ],
      },
    ]);

    await applySync(db, config);
    const [server] = await db.select().from(schema.servers).where(eq(schema.servers.id, 'web-2'));
    expect(server?.hostname).toBe('shop-web-2b.example.com');
  });

  it('archives a removed project with its servers and restores it when it comes back', async () => {
    await applySync(db, await load());
    const projectFile = join(root, 'projects/corporate-site/project.yaml');
    const original = await readFile(projectFile, 'utf8');
    await rm(join(root, 'projects/corporate-site'), { recursive: true });

    const { changes } = await applySync(db, await load());
    expect(changes).toContainEqual({ action: 'archive', entity: 'project', key: 'corporate-site' });
    expect(changes).toContainEqual({
      action: 'remove',
      entity: 'owner',
      key: 'corporate-site/backend/ola',
    });

    const archivedServers = await db
      .select()
      .from(schema.servers)
      .where(eq(schema.servers.projectId, 'corporate-site'));
    expect(archivedServers.every((s) => s.archivedAt !== null)).toBe(true);
    // Ola owns no other project, but people are archived only when removed from people.yaml.
    const [ola] = await db.select().from(schema.people).where(eq(schema.people.id, 'ola'));
    expect(ola?.archivedAt).toBeNull();

    await cp(EXAMPLE + '/projects/corporate-site', join(root, 'projects/corporate-site'), {
      recursive: true,
    });
    await writeFile(projectFile, original);
    const restored = await applySync(db, await load());
    expect(restored.changes).toContainEqual({
      action: 'restore',
      entity: 'project',
      key: 'corporate-site',
    });
    const [project] = await db
      .select()
      .from(schema.projects)
      .where(eq(schema.projects.id, 'corporate-site'));
    expect(project?.archivedAt).toBeNull();
  });

  it('moves ownership between people', async () => {
    await applySync(db, await load());
    await edit('projects/shop-frontend/project.yaml', (t) =>
      t.replace('frontend: [anna]', 'frontend: [ola]'),
    );

    const { changes } = await applySync(db, await load());

    expect(changes).toEqual([
      { action: 'remove', entity: 'owner', key: 'shop-frontend/frontend/anna' },
      { action: 'add', entity: 'owner', key: 'shop-frontend/frontend/ola' },
    ]);
  });
});

describe('formatPlan', () => {
  it('renders changes like terraform plan', async () => {
    await applySync(db, await load());
    await edit('projects/shop-frontend/project.yaml', (t) =>
      t
        .replace('name: Shop frontend', 'name: Online shop')
        .replace('frontend: [anna]', 'frontend: [anna, ola]'),
    );
    await rm(join(root, 'projects/corporate-site'), { recursive: true });

    const plan = formatPlan(await planSync(db, await load()));

    expect(plan).toBe(
      [
        '- project  corporate-site (archived, history kept)',
        '~ project  shop-frontend',
        '    name: "Shop frontend" → "Online shop"',
        '- server  corporate-site/author (archived, history kept)',
        '- server  corporate-site/dispatcher (archived, history kept)',
        '- server  corporate-site/publish-1 (archived, history kept)',
        '- server  corporate-site/publish-2 (archived, history kept)',
        '- owner  ola is no longer backend of corporate-site',
        '- owner  tomasz is no longer devops of corporate-site',
        '+ owner  ola becomes frontend of shop-frontend',
        '- viewer  anna is no longer a viewer of corporate-site',
        '',
        'Plan: 1 to add, 1 to change, 8 to archive or remove.',
      ].join('\n'),
    );
  });

  it('says when there is nothing to do', () => {
    expect(formatPlan([])).toBe('No changes. The database matches the configuration.');
  });
});
