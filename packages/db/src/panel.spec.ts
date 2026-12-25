import { PGlite } from '@electric-sql/pglite';
import { loadConfig } from '@peregrine/config';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MIGRATIONS_FOLDER } from './database.js';
import {
  listConfigDeployments,
  listProjectSummaries,
  personNames,
  projectHistory,
} from './panel.js';
import * as schema from './schema.js';
import { applySync } from './sync.js';

const EXAMPLE = new URL('../../../examples/config', import.meta.url).pathname;

let client: PGlite;
let db: PgliteDatabase<typeof schema>;

beforeEach(async () => {
  client = new PGlite();
  db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  const loaded = await loadConfig(EXAMPLE);
  if (!loaded.config) throw new Error('example configuration is invalid');
  await applySync(db, loaded.config, { commit: 'abc1234' });
});

afterEach(async () => {
  await client.close();
});

function incident(subject: string, severity: string, status: string) {
  const at = new Date('2026-12-20T10:00:00Z');
  return {
    projectId: 'shop-frontend',
    ruleId: 'checkout-worker',
    ruleType: 'process',
    subject,
    severity,
    status,
    title: `${subject} is down`,
    details: {},
    occurrences: 1,
    openedAt: at,
    lastSeenAt: at,
  };
}

describe('listProjectSummaries', () => {
  it('lists projects with owners, servers and open incidents per severity', async () => {
    await db
      .insert(schema.incidents)
      .values([
        incident('web-1', 'critical', 'open'),
        incident('web-2', 'critical', 'acknowledged'),
        incident('staging', 'high', 'resolved'),
      ]);

    const summaries = await listProjectSummaries(db);
    expect(summaries.map((p) => p.id)).toEqual(['company-blog', 'corporate-site', 'shop-frontend']);

    const shop = summaries.find((p) => p.id === 'shop-frontend');
    expect(shop).toMatchObject({
      name: 'Shop frontend',
      stack: ['node', 'nextjs'],
      owners: [
        { role: 'devops', personId: 'tomasz', name: 'Tomasz Kowalski' },
        { role: 'frontend', personId: 'anna', name: 'Anna Nowak' },
      ],
      servers: { total: 3, reporting: 0, silent: 0, never: 3 },
      openIncidents: { critical: 2 },
    });
  });

  it('narrows to one project and ignores archived ones', async () => {
    expect(await listProjectSummaries(db, { projectId: 'company-blog' })).toHaveLength(1);
    await db.update(schema.projects).set({ archivedAt: new Date() });
    expect(await listProjectSummaries(db)).toEqual([]);
  });
});

describe('projectHistory', () => {
  const now = new Date('2026-12-22T12:00:00Z');

  it('shows the most severe unresolved incident of each day', async () => {
    await db.insert(schema.incidents).values([
      { ...incident('web-1', 'medium', 'open'), openedAt: new Date('2026-12-21T09:00:00Z') },
      {
        ...incident('web-2', 'critical', 'resolved'),
        openedAt: new Date('2026-12-20T23:00:00Z'),
        resolvedAt: new Date('2026-12-21T01:00:00Z'),
      },
      {
        ...incident('staging', 'high', 'resolved'),
        openedAt: new Date('2026-12-01T10:00:00Z'),
        resolvedAt: new Date('2026-12-02T10:00:00Z'),
      },
    ]);
    const history = await projectHistory(
      db,
      { projectIds: ['shop-frontend', 'company-blog'], days: 4 },
      now,
    );
    expect(history.get('shop-frontend')).toEqual([
      { date: '2026-12-19', incidents: 0, worst: null },
      { date: '2026-12-20', incidents: 1, worst: 'critical' },
      { date: '2026-12-21', incidents: 2, worst: 'critical' },
      { date: '2026-12-22', incidents: 1, worst: 'medium' },
    ]);
    expect(history.get('company-blog')?.every((d) => d.worst === null)).toBe(true);
  });

  it('answers for no projects', async () => {
    expect(await projectHistory(db, { projectIds: [], days: 4 }, now)).toEqual(new Map());
  });
});

describe('personNames', () => {
  it('maps ids to names and leaves out unknown ones', async () => {
    expect(await personNames(db, ['anna', 'nobody'])).toEqual(new Map([['anna', 'Anna Nowak']]));
    expect(await personNames(db, [])).toEqual(new Map());
  });
});

describe('listConfigDeployments', () => {
  it('lists deployments newest first with their commit and changes', async () => {
    const loaded = await loadConfig(EXAMPLE);
    if (!loaded.config) throw new Error('example configuration is invalid');
    await applySync(db, loaded.config, { commit: 'def5678' });

    const deployments = await listConfigDeployments(db);
    expect(deployments.map((d) => d.commit)).toEqual(['def5678', 'abc1234']);
    expect(deployments[1]?.changeCount).toBeGreaterThan(0);
    expect(deployments[1]?.changes[0]).toMatchObject({ action: 'create' });
    expect(await listConfigDeployments(db, { limit: 1 })).toHaveLength(1);
  });
});
