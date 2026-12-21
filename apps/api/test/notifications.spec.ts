import 'reflect-metadata';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PGlite } from '@electric-sql/pglite';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { LoadedConfig } from '@peregrine/config';
import { createAgentToken, listNotifications, MIGRATIONS_FOLDER, schema } from '@peregrine/db';
import { Simulation } from '@peregrine/simulator';
import type { OsvClient } from '@peregrine/vulnerabilities';
import { Queue } from 'bullmq';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { SMTPServer } from 'smtp-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { loadEnv } from '../src/config/env.js';
import { NotificationDispatcher } from '../src/notifications/notification-dispatcher.js';
import { loadValidConfig, syncConfig } from '../src/runtime/prepare.js';

// Needs a Redis server: `docker compose up -d redis` locally, a service container in CI.
const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
const EXAMPLE = new URL('../../../examples/config', import.meta.url).pathname;
const silent = { log() {}, warn() {}, error() {} };

interface TeamsBody {
  attachments: {
    content: {
      msteams: { entities: { text: string; mentioned: { id: string } }[] };
      body: { text?: string; inlines?: { text: string }[] }[];
    };
  }[];
}

interface Mail {
  to: string[];
  user: string | undefined;
  data: string;
}

async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

describe('notifications', () => {
  const prefix = `peregrine-test-${process.pid}-${Date.now()}`;
  const mails: Mail[] = [];
  const slackPosts: { path: string; body: { text: string } }[] = [];
  const teamsPosts: { path: string; body: TeamsBody }[] = [];
  let smtp: SMTPServer;
  let slack: Server;
  let app: NestFastifyApplication;
  let client: PGlite;
  let db: PgliteDatabase<typeof schema>;

  beforeAll(async () => {
    smtp = new SMTPServer({
      authOptional: true,
      disabledCommands: ['STARTTLS'],
      // Closing waits for open connections at most this long.
      closeTimeout: 1000,
      onAuth(auth, _session, callback) {
        callback(null, { user: `${auth.username}:${auth.password ?? ''}` });
      },
      onData(stream, session, callback) {
        let data = '';
        stream.on('data', (chunk: Buffer) => (data += chunk.toString()));
        stream.on('end', () => {
          mails.push({
            to: session.envelope.rcptTo.map((r) => r.address),
            user: session.user as string | undefined,
            data,
          });
          callback();
        });
      },
    });
    await new Promise<void>((resolve) => smtp.listen(0, '127.0.0.1', resolve));
    const { port } = smtp.server.address() as AddressInfo;
    // The example's SMTP password is ${secret:SMTP_PASSWORD}.
    process.env.SMTP_PASSWORD = 'from-the-environment';

    // A stand-in for Slack's incoming webhook, which answers `ok`, and for a Teams
    // Workflows webhook, which answers 202 Accepted.
    slack = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk: Buffer) => (body += chunk.toString()));
      request.on('end', () => {
        const path = request.url ?? '';
        if (path.startsWith('/workflows/')) {
          teamsPosts.push({ path, body: JSON.parse(body) as TeamsBody });
          response.statusCode = 202;
          response.end();
          return;
        }
        slackPosts.push({ path, body: JSON.parse(body) as { text: string } });
        response.end('ok');
      });
    });
    await new Promise<void>((resolve) => slack.listen(0, '127.0.0.1', resolve));
    const slackPort = (slack.address() as AddressInfo).port;
    // shop-frontend's webhook is ${secret:SLACK_WEBHOOK_SHOP}.
    process.env.SLACK_WEBHOOK_SHOP = `http://127.0.0.1:${slackPort}/services/T0/B0/shop`;
    process.env.TEAMS_WEBHOOK_SHOP = `http://127.0.0.1:${slackPort}/workflows/shop`;
    process.env.TEAMS_WEBHOOK_REPORTS = `http://127.0.0.1:${slackPort}/workflows/reports`;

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
    const loaded = await loadValidConfig(env.CONFIG_DIR, silent);
    const email = loaded.peregrine.channels.email;
    if (!email) throw new Error('the example configures email');
    const config: LoadedConfig = {
      ...loaded,
      peregrine: {
        ...loaded.peregrine,
        channels: { email: { ...email, smtp: { ...email.smtp, host: '127.0.0.1', port } } },
      },
    };
    await syncConfig(db, config, undefined, silent);
    // The scheduled vulnerability scan also runs; it must not reach the real OSV.
    const osv: OsvClient = {
      queryBatch: (queries) => Promise.resolve(queries.map(() => [])),
      getAdvisory: (id) => Promise.reject(new Error(`no ${id}`)),
    };
    app = await createApp(env, { db, config, osv });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
    for (const name of ['notifications', 'vulnerabilities']) {
      const queue = new Queue(name, { connection: { url: REDIS_URL }, prefix });
      await queue.obliterate({ force: true });
      await queue.close();
    }
    await client.close();
    await new Promise<void>((resolve) => {
      smtp.close(() => {
        resolve();
      });
    });
    await new Promise<void>((resolve) =>
      slack.close(() => {
        resolve();
      }),
    );
    delete process.env.SMTP_PASSWORD;
    delete process.env.SLACK_WEBHOOK_SHOP;
    delete process.env.TEAMS_WEBHOOK_SHOP;
    delete process.env.TEAMS_WEBHOOK_REPORTS;
  });

  it('emails the owner in the rule’s role and mentions them in Slack and Teams when a watched process stays down', async () => {
    const { token } = await createAgentToken(db, 'shop-frontend', 'web-2');
    const sim = new Simulation({
      profile: 'node',
      scenario: 'outage',
      hostname: 'shop-web-2.example.com',
      intervalSeconds: 60,
      seed: 4,
    });
    // checkout-queue-stopped: checkout-worker down for 2m, critical, notifies devops (tomasz).
    const start = Date.now() - 3 * 60_000;
    for (let minute = 0; minute < 3; minute++) {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/ingest',
        headers: { authorization: `Bearer ${token}` },
        payload: sim.next(new Date(start + minute * 60_000)),
      });
      expect(response.statusCode).toBe(202);
    }

    const sent = await eventually(
      () => listNotifications(db, { statuses: ['sent'] }),
      (rows) => rows.length > 2,
    );
    expect(sent.map((n) => [n.kind, n.channel, n.recipients]).sort()).toEqual([
      ['opened', 'email', ['tomasz@example.com']],
      ['opened', 'slack:shop-frontend', ['<@U04TOMASZ01>']],
      ['opened', 'teams:shop-frontend', ['Tomasz Kowalski <tomasz@example.com>']],
    ]);
    expect(teamsPosts).toHaveLength(1);
    const card = teamsPosts[0]?.body.attachments[0]?.content;
    expect(teamsPosts[0]?.path).toBe('/workflows/shop');
    expect(card?.msteams.entities).toMatchObject([
      { text: '<at>Tomasz Kowalski</at>', mentioned: { id: 'tomasz@example.com' } },
    ]);
    expect(card?.body[0]?.text).toBe('<at>Tomasz Kowalski</at>');
    expect(card?.body[1]?.inlines?.[0]?.text).toBe(
      '[CRITICAL] shop-frontend: checkout-worker is failed on web-2',
    );
    expect(slackPosts).toMatchObject([
      {
        path: '/services/T0/B0/shop',
        body: {
          text: '<@U04TOMASZ01> [CRITICAL] shop-frontend: checkout-worker is failed on web-2',
        },
      },
    ]);
    expect(mails).toHaveLength(1);
    expect(mails[0]?.to).toEqual(['tomasz@example.com']);
    expect(mails[0]?.user).toBe('peregrine@example.com:from-the-environment');
    // Long headers are folded onto the next line.
    expect(mails[0]?.data.replace(/\r\n /g, ' ')).toContain(
      'Subject: [Peregrine] [CRITICAL] shop-frontend: checkout-worker is failed on web-2',
    );
  });

  it("emails last month's report to the recipients on the 1st and posts it to Teams", async () => {
    mails.length = 0;
    teamsPosts.length = 0;
    await app.get(NotificationDispatcher).deliver(new Date('2027-01-01T06:00:00Z'));

    expect(teamsPosts.map((p) => p.path)).toEqual(['/workflows/reports']);
    expect(teamsPosts[0]?.body.attachments[0]?.content.body[0]?.inlines?.[0]?.text).toBe(
      'Monthly report: December 2026',
    );

    expect(mails).toHaveLength(1);
    expect(mails[0]?.to.sort()).toEqual(['anna@example.com', 'tomasz@example.com']);
    const data = mails[0]?.data.replace(/\r\n /g, ' ') ?? '';
    expect(data).toContain('Subject: [Peregrine] Monthly report: December 2026');
    expect(data).toContain('Peregrine monthly report: December 2026');

    // Later runs that day queue nothing more.
    await app.get(NotificationDispatcher).deliver(new Date('2027-01-01T06:01:00Z'));
    expect(mails).toHaveLength(1);
  });
});
