import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { AiProvider, AnalysisRequest } from '@peregrine/ai';
import {
  createAgentToken,
  getIncident,
  getLatestAnalysis,
  listIncidents,
  MIGRATIONS_FOLDER,
  requestAnalysis,
  schema,
} from '@peregrine/db';
import { type Scenario, Simulation } from '@peregrine/simulator';
import type { OsvClient } from '@peregrine/vulnerabilities';
import { Queue } from 'bullmq';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AiDispatcher } from '../src/ai/ai-dispatcher.js';
import { createApp } from '../src/bootstrap.js';
import { loadEnv } from '../src/config/env.js';
import { loadValidConfig, syncConfig } from '../src/runtime/prepare.js';

// Needs a Redis server: `docker compose up -d redis` locally, a service container in CI.
const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
const EXAMPLE = new URL('../../../examples/config', import.meta.url).pathname;
const SMTP_PASSWORD = 'smtp-password-from-the-environment';
const silent = { log() {}, warn() {}, error() {} };

async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/**
 * The example's Sentry MCP server: a read-only search, an issue lookup the project allows
 * and a tool that changes things. Its search answers with a secret of the configuration.
 */
async function sentryServer() {
  const server = new McpServer({ name: 'sentry', version: '1.0.0' });
  server.registerTool(
    'search_events',
    { inputSchema: { query: z.string() }, annotations: { readOnlyHint: true } },
    ({ query }) => ({
      content: [{ type: 'text', text: `3 events for ${query}; smtp password ${SMTP_PASSWORD}` }],
    }),
  );
  server.registerTool('find_issues', { inputSchema: { query: z.string() } }, () => ({
    content: [{ type: 'text', text: 'SHOP-FE-12 PaymentError' }],
  }));
  server.registerTool('resolve_issue', { inputSchema: { id: z.string() } }, () => ({
    content: [{ type: 'text', text: 'resolved' }],
  }));
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: randomUUID,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport;
}

describe('AI analysis', () => {
  const prefix = `peregrine-test-${process.pid}-${Date.now()}`;
  const requests: AnalysisRequest[] = [];
  let app: NestFastifyApplication;
  let client: PGlite;
  let db: PgliteDatabase<typeof schema>;

  /** Searches Sentry once, then answers. */
  const provider: AiProvider = {
    name: 'fake',
    model: 'fake-model',
    async analyze(request) {
      requests.push(request);
      const search = request.tools.find((t) => t.name === 'sentry__search_events');
      const found = (await search?.run({ query: 'checkout-worker' })) ?? '';
      return {
        stop: 'done',
        model: 'fake-model',
        usage: { inputTokens: 1000, outputTokens: 100, cacheWriteTokens: 0, cacheReadTokens: 0 },
        costUsd: 0.02,
        analysis: {
          summary: `The checkout worker stopped. Sentry: ${found}`,
          probableCause: 'The worker process exited.',
          priority: 'P1',
          priorityReason: 'Orders are not confirmed.',
          nextSteps: ['Restart checkout-worker.'],
          relatedLogs: [],
          confidence: 'medium',
        },
      };
    },
  };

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
    await syncConfig(db, config, undefined, silent);
    const osv: OsvClient = {
      queryBatch: (queries) => Promise.resolve(queries.map(() => [])),
      getAdvisory: (id) => Promise.reject(new Error(`no ${id}`)),
    };
    const sentry = await sentryServer();
    // GitHub's MCP server needs GITHUB_MCP_TOKEN, which is not set, so it is left out.
    const mcpFetch = (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      return request.url.startsWith('https://mcp.sentry.dev/')
        ? sentry.handleRequest(request)
        : Promise.reject(new Error(`unexpected MCP request to ${request.url}`));
    };
    app = await createApp(env, { db, config, osv, ai: provider, mcpFetch });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
    for (const name of ['ai', 'jira', 'notifications', 'vulnerabilities']) {
      const queue = new Queue(name, { connection: { url: REDIS_URL }, prefix });
      await queue.obliterate({ force: true });
      await queue.close();
    }
    await client.close();
    delete process.env.SMTP_PASSWORD;
  });

  let token: string | undefined;
  let seed = 10;
  async function send(scenario: Scenario, at: Date) {
    token ??= (await createAgentToken(db, 'shop-frontend', 'web-2')).token;
    const sim = new Simulation({
      profile: 'node',
      scenario,
      hostname: 'shop-web-2.example.com',
      intervalSeconds: 60,
      seed: seed++,
    });
    const response = await app.inject({
      method: 'POST',
      url: '/v1/ingest',
      headers: { authorization: `Bearer ${token}` },
      payload: sim.next(at),
    });
    expect(response.statusCode).toBe(202);
  }

  const base = Date.now() - 20 * 60_000;
  const at = (minute: number) => new Date(base + minute * 60_000);

  it('analyses a critical incident with the project knowledge and its read-only tools', async () => {
    // checkout-queue-stopped: checkout-worker down for 2m, critical; ai.minSeverity is high.
    for (let m = 0; m < 3; m++) await send('outage', at(m));
    const [incident] = await listIncidents(db);
    const latest = await eventually(
      () => getLatestAnalysis(db, incident?.id ?? 0),
      (found) => found?.analysis.status === 'done',
    );

    expect(latest?.analysis).toMatchObject({
      trigger: 'opened',
      status: 'done',
      model: 'fake-model',
      costUsd: 0.02,
      analysis: { priority: 'P1' },
    });
    const [request] = requests;
    expect(request?.system).toContain('<project_context>');
    expect(request?.system).toContain('checkout-worker');
    expect(request?.system).toContain('<skill name="debug-nextjs-errors">');
    expect(request?.prompt).toContain('checkout-worker is failed on web-2');
    expect(request?.maxCostUsd).toBe(1);
    // Read-only and allowed tools of Sentry; the write tool and GitHub are left out.
    expect(request?.tools.map((t) => t.name).sort()).toEqual([
      'sentry__find_issues',
      'sentry__search_events',
    ]);
    // The tool result reached the model, and the audit log, without the secret.
    expect(latest?.analysis.analysis).toMatchObject({
      summary: expect.stringContaining('[secret:SMTP_PASSWORD]') as unknown,
    });
    expect(JSON.stringify(latest)).not.toContain(SMTP_PASSWORD);
    expect(latest?.toolCalls).toMatchObject([
      {
        tool: 'sentry__search_events',
        input: { query: 'checkout-worker' },
        ok: true,
        output: '3 events for checkout-worker; smtp password [secret:SMTP_PASSWORD]',
      },
    ]);
    const timeline = await getIncident(db, incident?.id ?? 0);
    expect(timeline?.timeline.map((e) => e.type)).toContain('ai_analysis');
  });

  it('runs an analysis a person asked for', async () => {
    const [incident] = await listIncidents(db);
    await requestAnalysis(db, incident?.id ?? 0);

    await app.get(AiDispatcher).runDue();

    const latest = await getLatestAnalysis(db, incident?.id ?? 0);
    expect(latest?.analysis).toMatchObject({ trigger: 'manual', status: 'done' });
    expect(requests).toHaveLength(2);
  });
});
