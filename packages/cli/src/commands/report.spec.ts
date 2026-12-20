import { PGlite } from '@electric-sql/pglite';
import { loadConfig } from '@peregrine/config';
import { applySync, MIGRATIONS_FOLDER, schema } from '@peregrine/db';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { reportCommand } from './report.js';
import type { DatabaseDependencies } from './shared.js';

const EXAMPLE = new URL('../../../../examples/config', import.meta.url).pathname;
const opts = { databaseUrl: 'postgres://test', config: EXAMPLE };

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let deps: DatabaseDependencies;

beforeEach(async () => {
  client = new PGlite();
  db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  const { config } = await loadConfig(EXAMPLE);
  if (!config) throw new Error('example config should load');
  await applySync(db, config);
  deps = {
    openDatabase: () => ({ db, close: () => Promise.resolve() }),
    now: () => new Date('2027-01-15T10:00:00Z'),
  };
});

afterEach(async () => {
  await client.close();
});

describe('peregrine report', () => {
  it("prints last month's report by default", async () => {
    const { ok, output } = await reportCommand(undefined, opts, {}, deps);

    expect(ok).toBe(true);
    expect(output.split('\n').slice(0, 5)).toEqual([
      '[Peregrine] Monthly report: December 2026',
      '',
      'Peregrine monthly report: December 2026',
      'Example Agency',
      '',
    ]);
    expect(output).toContain('  Opened: 0 (0 critical, 0 high, 0 medium, 0 low)');
  });

  it('prints the data as JSON and explains a wrong month', async () => {
    const { output } = await reportCommand('2026-11', { ...opts, json: true }, {}, deps);
    expect(JSON.parse(output)).toMatchObject({ month: '2026-11', organization: 'Example Agency' });

    expect(await reportCommand('November', opts, {}, deps)).toEqual({
      ok: false,
      output: '✗ "November" is not a month; use YYYY-MM, e.g. 2026-11.',
    });
  });
});
