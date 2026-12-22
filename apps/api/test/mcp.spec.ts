import 'reflect-metadata';
import { PGlite } from '@electric-sql/pglite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  createAgentToken,
  createPersonToken,
  finishAnalysis,
  claimDueAnalysis,
  MIGRATIONS_FOLDER,
  schema,
} from '@peregrine/db';
import { type Scenario, Simulation } from '@peregrine/simulator';
import type { OsvClient } from '@peregrine/vulnerabilities';
import { Queue } from 'bullmq';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { loadEnv } from '../src/config/env.js';
import { loadValidConfig, syncConfig } from '../src/runtime/prepare.js';

// Needs a Redis server: `docker compose up -d redis` locally, a service container in CI.
const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
const EXAMPLE = new URL('../../../examples/config', import.meta.url).pathname;
const SMTP_PASSWORD = 'smtp-password-in-a-log-line';
const silent = { log() {}, warn() {}, error() {} };

type ToolResult = { content: { type: string; text?: string }[]; isError?: boolean };

describe('Peregrine MCP server', () => {
  const prefix = `peregrine-test-${process.pid}-${Date.now()}`;
  let app: NestFastifyApplication;
  let client: PGlite;
  let db: PgliteDatabase<typeof schema>;
  let url: URL;
  let mcp: Client;
  /** A session of ola, who loses access to shop-frontend in this suite. */
  let outsider: Client;

  beforeAll(async () => {
    process.env.SMTP_PASSWORD = SMTP_PASSWORD;
    const env = loadEnv({
      NODE_ENV: 'test',
      LOG_LEVEL: 'fatal',
      DATABASE_URL: 'postgresql://peregrine:peregrine@localhost:5432/peregrine',
      REDIS_URL,
      JOBS_PREFIX: prefix,
      CONFIG_DIR: EXAMPLE,
      AGENT_SILENCE_CHECK_SECONDS: '0',
    });
    client = new PGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
    const config = await loadValidConfig(env.CONFIG_DIR, silent);
    // Ola then sees only the projects she owns: company-blog and corporate-site.
    for (const p of config.people.people) p.access = 'assigned';
    await syncConfig(db, config, undefined, silent);
    const osv: OsvClient = {
      queryBatch: (queries) => Promise.resolve(queries.map(() => [])),
      getAdvisory: (id) => Promise.reject(new Error(`no ${id}`)),
    };
    app = await createApp(env, { db, config, osv });
    await app.listen(0, '127.0.0.1');
    url = new URL('/mcp', await app.getUrl());

    // An outage on web-2 opens checkout-queue-stopped, with an analysis queued.
    const { token } = await createAgentToken(db, 'shop-frontend', 'web-2');
    const base = Date.now() - 10 * 60_000;
    for (let m = 0; m < 3; m++) await send(token, 'outage', new Date(base + m * 60_000), m);
    const claimed = await claimDueAnalysis(db);
    await finishAnalysis(db, claimed?.analysis.id ?? 0, {
      status: 'done',
      model: 'claude-opus-5-5',
      analysis: {
        summary: `The worker stopped; the SMTP password ${SMTP_PASSWORD} was in a log.`,
        priority: 'P1',
      },
    });

    mcp = await connectAs('tomasz');
    outsider = await connectAs('ola');
  });

  afterAll(async () => {
    await mcp.close();
    await outsider.close();
    await app.close();
    for (const name of ['ai', 'jira', 'notifications', 'vulnerabilities']) {
      const queue = new Queue(name, { connection: { url: REDIS_URL }, prefix });
      await queue.obliterate({ force: true });
      await queue.close();
    }
    await client.close();
    delete process.env.SMTP_PASSWORD;
  });

  async function send(token: string, scenario: Scenario, at: Date, seed: number) {
    const sim = new Simulation({
      profile: 'node',
      scenario,
      hostname: 'shop-web-2.example.com',
      intervalSeconds: 60,
      seed,
    });
    const response = await app.inject({
      method: 'POST',
      url: '/v1/ingest',
      headers: { authorization: `Bearer ${token}` },
      payload: sim.next(at),
    });
    expect(response.statusCode).toBe(202);
  }

  async function connectAs(personId: string) {
    const person = await createPersonToken(db, personId);
    const session = new Client({ name: 'test', version: '1.0.0' });
    await session.connect(
      new StreamableHTTPClientTransport(url, {
        requestInit: { headers: { authorization: `Bearer ${person.token}` } },
      }),
    );
    return session;
  }

  async function call(name: string, args: Record<string, unknown> = {}, session = mcp) {
    const result = (await session.callTool({ name, arguments: args })) as ToolResult;
    const text = result.content.map((c) => c.text ?? '').join('');
    return { isError: result.isError === true, text, json: () => JSON.parse(text) as unknown };
  }

  it('refuses requests without a person token', async () => {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe('Bearer');
  });

  it('offers the tools, read-only except acknowledging', async () => {
    const { tools } = await mcp.listTools();

    expect(tools.map((t) => [t.name, t.annotations?.readOnlyHint])).toEqual([
      ['list_projects', true],
      ['list_incidents', true],
      ['get_incident', true],
      ['get_incident_trend', true],
      ['get_server_load', true],
      ['get_project', true],
      ['get_skill', true],
      ['get_inventory', true],
      ['list_vulnerabilities', true],
      ['find_component', true],
      ['acknowledge_incident', false],
    ]);
  });

  it('lists incidents and shows one with its logs and analysis, masked', async () => {
    const list = (await call('list_incidents', { project: 'shop-frontend' })).json() as {
      id: number;
      title: string;
    }[];
    expect(list).toMatchObject([{ title: 'checkout-worker is failed on web-2' }]);

    const details = await call('get_incident', { id: list[0]?.id });
    expect(details.json()).toMatchObject({
      incident: { ruleId: 'checkout-queue-stopped', status: 'open' },
      aiAnalysis: { status: 'done', priority: 'P1' },
      timeline: [{ type: 'opened' }, { type: 'ai_analysis' }],
    });
    expect((details.json() as { logs: unknown[] }).logs.length).toBeGreaterThan(0);
    expect(details.text).not.toContain(SMTP_PASSWORD);
    expect(details.text).toContain('[secret:SMTP_PASSWORD]');

    expect(await call('get_incident', { id: 999 })).toMatchObject({
      isError: true,
      text: 'There is no incident 999.',
    });
  });

  it('counts incidents and the load of servers over time', async () => {
    const trend = { project: 'shop-frontend', period: 'day', last: 2, timeZone: 'Europe/Warsaw' };
    const { opened } = (await call('get_incident_trend', trend)).json() as {
      opened: { group: string; counts: number[] }[];
    };
    expect(opened).toMatchObject([{ group: 'critical' }]);
    expect(opened[0]?.counts.reduce((a, b) => a + b)).toBe(1);

    const load = (await call('get_server_load', { project: 'shop-frontend', hours: 1 })).json();
    expect(load).toMatchObject({
      intervalMinutes: 5,
      servers: [
        {
          server: 'web-2',
          at: expect.arrayContaining([
            expect.stringMatching(/^\d{4}-\d\d-\d\d \d\d:\d\d$/),
          ]) as unknown,
          cpuPercent: expect.arrayContaining([expect.any(Number)]) as unknown,
        },
      ],
    });
    expect(await call('get_incident_trend', { ...trend, timeZone: 'Mars' })).toMatchObject({
      isError: true,
    });
  });

  it('gives the project context, skills and inventory', async () => {
    const project = (await call('get_project', { project: 'shop-frontend' })).json();
    expect(project).toMatchObject({
      stack: ['node', 'nextjs'],
      owners: { frontend: ['anna'], devops: ['tomasz'] },
      mcpServers: ['github', 'sentry'],
      skills: [{ name: 'debug-nextjs-errors' }],
      context: expect.stringContaining('checkout-worker') as unknown,
    });

    const skill = (
      await call('get_skill', { project: 'shop-frontend', name: 'debug-nextjs-errors' })
    ).json() as { skill: string };
    expect(skill.skill).toContain('name: debug-nextjs-errors');
    expect(await call('get_skill', { project: 'shop-frontend', name: 'x' })).toMatchObject({
      isError: true,
    });

    const inventory = (
      await call('get_inventory', { project: 'shop-frontend', server: 'web-2' })
    ).json() as { servers: { id: string; status: string }[]; components: unknown[] };
    expect(inventory.servers).toMatchObject([{ id: 'web-2', status: 'reporting' }]);
    expect(inventory.components.length).toBeGreaterThan(0);

    expect(await call('get_project', { project: 'nope' })).toMatchObject({ isError: true });
  });

  it('keeps every tool to the projects of the person', async () => {
    const as = (name: string, args = {}) => call(name, args, outsider);
    const [incident] = (await call('list_incidents')).json() as { id: number }[];
    const id = incident?.id;
    const component = (
      (await call('get_inventory', { project: 'shop-frontend' })).json() as {
        components: { name: string }[];
      }
    ).components[0]?.name;
    expect((await call('find_component', { name: component })).json()).not.toMatchObject({
      total: 0,
    });

    const projects = (await as('list_projects')).json() as { id: string }[];
    expect(projects.map((p) => p.id)).toEqual(['company-blog', 'corporate-site']);
    expect((await as('list_incidents', { status: 'all' })).json()).toEqual([]);
    expect((await as('list_vulnerabilities')).json()).toMatchObject({ total: 0 });
    expect((await as('find_component', { name: component })).json()).toMatchObject({ total: 0 });

    // As if they did not exist, so the answer does not reveal that they do.
    const noIncident = { isError: true, text: `There is no incident ${String(id)}.` };
    expect(await as('get_incident', { id })).toMatchObject(noIncident);
    expect(await as('acknowledge_incident', { id })).toMatchObject(noIncident);
    const project = 'shop-frontend';
    const noProject = {
      isError: true,
      text: 'There is no project "shop-frontend". Projects: company-blog, corporate-site.',
    };
    const periods = { period: 'day', last: 2 };
    expect((await as('get_incident_trend', periods)).json()).toMatchObject({ opened: [] });
    expect(await as('get_incident_trend', { ...periods, project })).toMatchObject(noProject);
    expect(await as('get_server_load', { project, hours: 1 })).toMatchObject(noProject);
    for (const name of ['list_incidents', 'get_project', 'get_inventory', 'list_vulnerabilities']) {
      expect(await as(name, { project })).toMatchObject(noProject);
    }
    expect(await as('get_skill', { project, name: 'debug-nextjs-errors' })).toMatchObject(
      noProject,
    );
  });

  it('acknowledges an incident as the person of the token', async () => {
    const [incident] = (await call('list_incidents')).json() as { id: number }[];

    expect((await call('acknowledge_incident', { id: incident?.id })).json()).toEqual({
      id: incident?.id,
      status: 'acknowledged',
      acknowledgedBy: 'tomasz',
    });
    expect(await call('acknowledge_incident', { id: incident?.id })).toMatchObject({
      isError: true,
      text: expect.stringContaining('only open incidents can be acknowledged') as unknown,
    });
  });
});
