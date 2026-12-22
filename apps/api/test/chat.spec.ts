import 'reflect-metadata';
import { PGlite } from '@electric-sql/pglite';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { AiProvider, ChatRequest } from '@peregrine/ai';
import type { LoadedConfig } from '@peregrine/config';
import { createPersonToken, MIGRATIONS_FOLDER, schema } from '@peregrine/db';
import { eq } from 'drizzle-orm';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import type { ChatEvent } from '../src/chat/chat.service.js';
import { loadEnv } from '../src/config/env.js';
import { loadValidConfig, syncConfig } from '../src/runtime/prepare.js';

const EXAMPLE = new URL('../../../examples/config', import.meta.url).pathname;
const silent = { log() {}, warn() {}, error() {} };
const SECRET = 'jira-token-in-a-question';
const USAGE = { inputTokens: 100, outputTokens: 10, cacheWriteTokens: 0, cacheReadTokens: 0 };

describe('panel chat', () => {
  let app: NestFastifyApplication;
  let client: PGlite;
  let db: PgliteDatabase<typeof schema>;
  let config: LoadedConfig;
  let base: string;
  let anna: string;
  let tomasz: string;
  let requests: ChatRequest[] = [];
  /** What the fake model does with a question. */
  let reply: (request: ChatRequest) => Promise<void>;
  let costUsd = 0.01;

  const ai: AiProvider = {
    name: 'fake',
    model: 'fake-1',
    analyze: () => Promise.reject(new Error('not used')),
    async chat(request) {
      requests.push(request);
      await reply(request);
      return {
        stop: request.signal.aborted ? 'stopped' : 'done',
        model: 'fake-1',
        usage: USAGE,
        costUsd,
      };
    },
  };

  beforeAll(async () => {
    process.env.JIRA_API_TOKEN = SECRET;
    const env = loadEnv({
      NODE_ENV: 'test',
      LOG_LEVEL: 'fatal',
      DATABASE_URL: 'postgresql://peregrine:peregrine@localhost:5432/peregrine',
      REDIS_URL: 'redis://localhost:6379',
      JOBS_ENABLED: 'false',
      CONFIG_DIR: EXAMPLE,
      AGENT_SILENCE_CHECK_SECONDS: '0',
    });
    client = new PGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
    config = await loadValidConfig(env.CONFIG_DIR, silent);
    await syncConfig(db, config, undefined, silent);
    // Its data must not reach the AI provider.
    const blog = config.projects.find((p) => p.id === 'company-blog');
    if (blog) blog.project.ai.enabled = false;
    app = await createApp(env, { db, config, ai });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    anna = (await createPersonToken(db, 'anna')).token;
    tomasz = (await createPersonToken(db, 'tomasz')).token;
  });

  beforeEach(() => {
    requests = [];
    costUsd = 0.01;
    reply = (request) => {
      request.onText('All ');
      request.onText('good.');
      return Promise.resolve();
    };
  });

  afterAll(async () => {
    await app.close();
    await client.close();
    delete process.env.JIRA_API_TOKEN;
  });

  const call = (token: string, path: string, init: RequestInit = {}) =>
    fetch(`${base}/v1/chat${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    });
  const ask = (token: string, body: Record<string, unknown>, signal?: AbortSignal) =>
    call(token, '/answers', {
      method: 'POST',
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
  const eventsOf = async (response: Response) =>
    (await response.text())
      .split('\n\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => JSON.parse(line.slice(6)) as ChatEvent);
  const started = (events: ChatEvent[]) => {
    const [first] = events;
    if (first?.type !== 'start') throw new Error('the answer did not start');
    return first;
  };

  it('needs a person token and offers only projects with AI turned on', async () => {
    expect((await call('pgp_wrong', '')).status).toBe(401);
    expect((await ask('pgp_wrong', { text: 'Hi' })).status).toBe(401);

    const status = (await (await call(anna, '')).json()) as { projects: { id: string }[] };
    expect(status).toMatchObject({ available: true });
    expect(status.projects.map((p) => p.id)).toEqual(['corporate-site', 'shop-frontend']);
    expect((await ask(anna, { text: 'Hi', project: 'company-blog' })).status).toBe(400);
  });

  it('offers and answers about the projects of the person only', async () => {
    await db
      .delete(schema.projectViewers)
      .where(eq(schema.projectViewers.projectId, 'corporate-site'));
    try {
      const status = (await (await call(anna, '')).json()) as { projects: { id: string }[] };
      expect(status.projects.map((p) => p.id)).toEqual(['shop-frontend']);
      expect((await ask(anna, { text: 'Hi', project: 'corporate-site' })).status).toBe(400);

      let listed: string | undefined;
      reply = async ({ tools }) => {
        listed = await tools.find((t) => t.name === 'list_projects')?.run({});
      };
      await (await ask(anna, { text: 'Which projects?' })).text();
      expect(listed).toContain('shop-frontend');
      expect(listed).not.toContain('corporate-site');
    } finally {
      await db
        .insert(schema.projectViewers)
        .values({ projectId: 'corporate-site', personId: 'anna' });
    }
  });

  it('answers with read-only tools and stores the conversation', async () => {
    reply = async ({ tools, onText }) => {
      expect(tools.map((t) => t.name)).not.toContain('acknowledge_incident');
      const run = (name: string, input = {}) => tools.find((t) => t.name === name)?.run(input);
      expect(await run('list_projects')).not.toContain('company-blog');
      await expect(run('get_project', { project: 'company-blog' })).rejects.toThrow('no project');
      onText('Two projects.');
    };
    const response = await ask(anna, {
      text: `Which projects? My key is ${SECRET}`,
      project: 'shop-frontend',
      timeZone: 'Europe/Warsaw',
    });
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const events = await eventsOf(response);

    expect(events.map((e) => e.type)).toEqual(['start', 'tool', 'tool', 'text', 'end']);
    expect(events.at(-1)).toMatchObject({
      status: 'done',
      messageId: expect.any(Number) as number,
    });
    const sent = requests[0]?.messages[0]?.text;
    expect(sent).toContain('Chosen project: Shop frontend (shop-frontend)');
    expect(sent).toContain('Europe/Warsaw');
    expect(sent).not.toContain(SECRET);

    const { conversation } = started(events);
    const stored = await call(anna, `/conversations/${conversation.id}`);
    const text = await stored.text();
    expect(text).not.toContain(SECRET);
    expect(JSON.parse(text)).toMatchObject({
      messages: [
        { role: 'user' },
        {
          role: 'assistant',
          text: 'Two projects.',
          tools: [
            { tool: 'list_projects', ok: true },
            { tool: 'get_project', ok: false },
          ],
        },
      ],
    });
    expect((await call(tomasz, `/conversations/${conversation.id}`)).status).toBe(404);
    expect((await ask(tomasz, { text: 'Hi', conversationId: conversation.id })).status).toBe(404);
  });

  it('continues a conversation, replaces a question, renames and deletes', async () => {
    const first = started(await eventsOf(await ask(anna, { text: 'One' })));
    const conversationId = first.conversation.id;
    await (await ask(anna, { text: 'Two', conversationId })).text();
    expect(requests[1]?.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);

    await (await ask(anna, { text: 'Uno', conversationId, replaces: first.questionId })).text();
    expect(requests[2]?.messages).toHaveLength(1);

    const path = `/conversations/${conversationId}`;
    const rename = { method: 'PATCH', body: JSON.stringify({ title: 'Numbers' }) };
    expect((await call(anna, path, rename)).status).toBe(204);
    expect(await (await call(anna, path)).json()).toMatchObject({
      conversation: { title: 'Numbers' },
      messages: [{ text: 'Uno' }, { text: 'All good.' }],
    });
    const remove = { method: 'DELETE', body: '{}' };
    expect((await call(tomasz, path, remove)).status).toBe(404);
    expect((await call(anna, path, remove)).status).toBe(204);
    expect((await call(anna, path)).status).toBe(404);
  });

  const upload = (token: string, name: string, body: string | Buffer) =>
    fetch(`${base}/v1/chat/files?name=${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' },
      body: new Uint8Array(Buffer.from(body)),
    });
  const uploaded = async (response: Response) => {
    expect(response.status).toBe(201);
    return (await response.json()) as { id: string; name: string; kind: string };
  };
  const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

  it('answers about attached files, with text masked', async () => {
    const log = await uploaded(await upload(anna, 'błąd.log', `failed with ${SECRET}`));
    const image = await uploaded(await upload(anna, 'screen.txt', PNG));
    expect([log.kind, image.kind]).toEqual(['text', 'image']);

    const files = [log.id, image.id];
    expect((await ask(tomasz, { text: 'Mine?', files })).status).toBe(400);
    const first = started(await eventsOf(await ask(anna, { text: 'What failed?', files })));
    expect(first.files.map((f) => f.name).sort()).toEqual(['błąd.log', 'screen.txt']);
    const sent = requests[0]?.messages[0]?.files ?? [];
    expect(sent.find((f) => f.kind === 'text')?.data.toString()).toBe(
      'failed with [secret:JIRA_API_TOKEN]',
    );
    expect(sent.find((f) => f.kind === 'image')).toMatchObject({ mediaType: 'image/png' });

    // They stay with the conversation.
    const conversationId = first.conversation.id;
    await (await ask(anna, { text: 'And now?', conversationId })).text();
    expect(requests[1]?.messages.map((m) => m.files?.length)).toEqual([2, undefined, undefined]);

    const opened = await call(anna, `/files/${image.id}`);
    expect(opened.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await opened.arrayBuffer())).toEqual(PNG);
    const text = await call(anna, `/files/${log.id}`);
    expect(text.headers.get('content-disposition')).toBe(
      "attachment; filename*=UTF-8''b%C5%82%C4%85d.log",
    );
    expect((await call(tomasz, `/files/${log.id}`)).status).toBe(404);
  });

  it('refuses files it cannot read', async () => {
    const code = async (name: string, body: string | Buffer) => {
      const response = await upload(anna, name, body);
      return [response.status, ((await response.json()) as { error?: string }).error];
    };
    expect(await code('a.docx', Buffer.from('504b03040000', 'hex'))).toEqual([415, 'file_type']);
    expect(await code('a.txt', Buffer.from('b3f3b3', 'hex'))).toEqual([415, 'file_type']);
    expect(await code('a.pdf', '%PDF-1.7 trailer << /Encrypt 5 0 R >>')).toEqual([
      415,
      'pdf_locked',
    ]);
    expect(await code('a.txt', 'x'.repeat(200_001))).toEqual([415, 'text_too_long']);
    expect((await upload(anna, 'a.txt', Buffer.alloc(5 * 1024 * 1024 + 1))).status).toBe(413);
    expect((await upload('pgp_wrong', 'a.txt', 'x')).status).toBe(401);
  });

  it('keeps what was written when the person stops the answer', async () => {
    reply = async ({ onText, signal }) => {
      onText('Half');
      await new Promise((resolve) => {
        signal.addEventListener('abort', resolve);
      });
    };
    const stop = new AbortController();
    const response = await ask(anna, { text: 'Long' }, stop.signal);
    const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
    let seen = '';
    while (!seen.includes('Half')) seen += (await reader?.read())?.value ?? '';
    stop.abort();
    const { conversation } = JSON.parse(seen.slice(6, seen.indexOf('\n\n'))) as {
      conversation: { id: string };
    };

    // The next question waits until the stopped answer is stored.
    reply = () => Promise.resolve();
    await (await ask(anna, { text: 'Next', conversationId: conversation.id })).text();
    expect(await (await call(anna, `/conversations/${conversation.id}`)).json()).toMatchObject({
      messages: [{ text: 'Long' }, { text: 'Half', status: 'stopped' }, { text: 'Next' }, {}],
    });
  });

  it('refuses questions once the month’s budget is spent', async () => {
    costUsd = 20;
    await (await ask(anna, { text: 'Expensive' })).text();
    const refused = await ask(tomasz, { text: 'Hi' });
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ error: 'budget_spent' });
  });
});
