import { PGlite } from '@electric-sql/pglite';
import { loadConfig } from '@peregrine/config';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addAnswer,
  addChatFile,
  addQuestion,
  deleteConversation,
  deleteOldConversations,
  deleteUnaskedFiles,
  getChatFiles,
  getConversation,
  listConversations,
  monthlyChatSpendUsd,
  renameConversation,
} from './chat.js';
import { MIGRATIONS_FOLDER } from './database.js';
import * as schema from './schema.js';
import { applySync } from './sync.js';

const EXAMPLE = new URL('../../../examples/config', import.meta.url).pathname;
const at = (iso: string) => new Date(iso);

let client: PGlite;
let db: PgliteDatabase<typeof schema>;

beforeAll(async () => {
  client = new PGlite();
  db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  const { config } = await loadConfig(EXAMPLE);
  if (!config) throw new Error('example configuration is invalid');
  await applySync(db, config);
});

afterAll(async () => {
  await client.close();
});

const answer = (conversationId: string, text: string, now: Date, personId = 'anna') =>
  addAnswer(
    db,
    {
      personId,
      conversationId,
      text,
      status: 'done',
      tools: [{ tool: 'list_incidents', input: {}, ok: true }],
      model: 'claude-opus-5-5',
      usage: { inputTokens: 10, outputTokens: 5, cacheWriteTokens: 0, cacheReadTokens: 0 },
      costUsd: 0.25,
    },
    now,
  );

describe('chat conversations', () => {
  it('keeps a conversation, titled with its first question, for its person only', async () => {
    const { conversation } = await addQuestion(
      db,
      { personId: 'anna', text: `What is\nopen? ${'x'.repeat(100)}` },
      at('2026-12-01T10:00:00Z'),
    );
    await answer(conversation.id, 'Nothing.', at('2026-12-01T10:00:05Z'));

    expect(conversation.title).toMatch(/^What is open\? x+…$/);
    expect(conversation.title).toHaveLength(80);
    const found = await getConversation(db, 'anna', conversation.id);
    expect(found?.messages).toMatchObject([
      { role: 'user' },
      { role: 'assistant', text: 'Nothing.', tools: [{ tool: 'list_incidents' }] },
    ]);

    expect(await listConversations(db, 'tomasz')).toEqual([]);
    expect(await getConversation(db, 'tomasz', conversation.id)).toBeUndefined();
    expect(await renameConversation(db, 'tomasz', conversation.id, 'Mine')).toBe(false);
    expect(await deleteConversation(db, 'tomasz', conversation.id)).toBe(false);
    await expect(
      addQuestion(db, { personId: 'tomasz', text: 'Hi', conversationId: conversation.id }),
    ).rejects.toThrow('no such conversation');
  });

  it('replaces a question together with what came after it', async () => {
    const now = at('2026-12-02T10:00:00Z');
    const { conversation, messages } = await addQuestion(db, { personId: 'anna', text: 'A' }, now);
    const answerId = await answer(conversation.id, 'to A', now);
    await addQuestion(db, { personId: 'anna', text: 'B', conversationId: conversation.id }, now);
    const replace = (replaces: number) =>
      addQuestion(
        db,
        { personId: 'anna', text: 'A2', conversationId: conversation.id, replaces },
        now,
      );

    await expect(replace(answerId ?? 0)).rejects.toThrow('no such question');
    const after = await replace(messages[0]?.id ?? 0);
    expect(after.messages.map((m) => m.text)).toEqual(['A2']);
  });

  it('attaches uploaded files to a question and keeps the chosen ones when it is replaced', async () => {
    const now = at('2026-12-03T10:00:00Z');
    const upload = (name: string, personId = 'anna') =>
      addChatFile(
        db,
        personId,
        { name, kind: 'text', mediaType: 'text/plain', data: Buffer.from(`in ${name}`) },
        now,
      );
    const [a, b, other] = [await upload('a.txt'), await upload('b.txt'), await upload('c', 'ola')];
    const { conversation, messages } = await addQuestion(
      db,
      { personId: 'anna', text: 'Read', files: [a.id, b.id] },
      now,
    );
    expect(messages[0]?.files.map((f) => f.name).sort()).toEqual(['a.txt', 'b.txt']);

    const replace = (files: string[]) =>
      addQuestion(
        db,
        {
          personId: 'anna',
          text: 'Read again',
          conversationId: conversation.id,
          replaces: messages[0]?.id ?? 0,
          files,
        },
        now,
      );
    // Someone else's file is refused, and nothing changes.
    await expect(replace([a.id, other.id])).rejects.toThrow('attachment is gone');
    expect(await getChatFiles(db, 'anna', [a.id, b.id, other.id])).toHaveLength(2);

    const after = await replace([a.id]);
    expect(after.messages.map((m) => m.files)).toEqual([[a]]);
    const left = await getChatFiles(db, 'anna', [a.id, b.id]);
    expect(left.map((f) => f.data.toString())).toEqual(['in a.txt']);
    // A file belongs to one question.
    await expect(
      addQuestion(db, { personId: 'anna', text: 'Other', files: [a.id] }, now),
    ).rejects.toThrow('attachment is gone');

    await deleteConversation(db, 'anna', conversation.id);
    expect(await getChatFiles(db, 'anna', [a.id])).toEqual([]);
  });

  it('keeps 20 uploads without a question, for a day', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 21; i++) {
      const file = { name: `${i}`, kind: 'text' as const, mediaType: 'text/plain' };
      const stored = await addChatFile(
        db,
        'tomasz',
        { ...file, data: Buffer.from('x') },
        new Date(at('2026-12-04T10:00:00Z').getTime() + i),
      );
      ids.push(stored.id);
    }
    const names = (await getChatFiles(db, 'tomasz', ids)).map((f) => Number(f.name));
    expect(names).toHaveLength(20);
    expect(names).not.toContain(0);
    await deleteUnaskedFiles(db, at('2026-12-05T11:00:00Z'));
    expect(await getChatFiles(db, 'tomasz', ids)).toEqual([]);
  });

  it('counts the month’s cost, also of deleted conversations', async () => {
    const now = at('2027-01-10T10:00:00Z');
    const { conversation } = await addQuestion(db, { personId: 'anna', text: 'Cost' }, now);
    await answer(conversation.id, 'One.', now);
    expect(await deleteConversation(db, 'anna', conversation.id)).toBe(true);
    expect(await answer(conversation.id, 'Too late.', now)).toBeUndefined();

    expect(await monthlyChatSpendUsd(db, now)).toBeCloseTo(0.5);
    expect(await monthlyChatSpendUsd(db, at('2027-02-01T00:00:00Z'))).toBe(0);
  });

  it('deletes conversations some days after their last message', async () => {
    const { conversation } = await addQuestion(
      db,
      { personId: 'tomasz', text: 'Recent' },
      at('2027-01-20T00:00:00Z'),
    );
    const deleted = await deleteOldConversations(db, 30, at('2027-02-10T00:00:00Z'));

    expect(deleted).toBeGreaterThan(0);
    expect(await listConversations(db, 'anna')).toEqual([]);
    expect(await listConversations(db, 'tomasz')).toMatchObject([{ id: conversation.id }]);
  });
});
