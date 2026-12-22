import { and, asc, desc, eq, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import type { Executor } from './database.js';
import { chatConversations, chatFiles, chatMessages, chatUsage } from './schema.js';

/*
 * Conversations with the AI in the web panel. Every function takes the person and works
 * only on their own conversations.
 */

export type ChatAnswerStatus = 'done' | 'stopped' | 'length' | 'budget' | 'refusal' | 'failed';

export interface ChatToolUse {
  tool: string;
  input: Record<string, unknown>;
  ok: boolean;
}

export interface ChatConversation {
  id: string;
  title: string;
  lastMessageAt: Date;
}

export type ChatFileKind = 'image' | 'pdf' | 'text';

export interface ChatFile {
  id: string;
  name: string;
  kind: ChatFileKind;
  /** Bytes. */
  size: number;
}

export interface ChatFileContent extends ChatFile {
  mediaType: string;
  data: Buffer;
}

export interface ChatMessage {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  status: ChatAnswerStatus;
  tools: ChatToolUse[];
  /** Attached to a question. */
  files: ChatFile[];
  createdAt: Date;
}

export class ChatError extends Error {}

/** An attachment that is gone, or that is not the person's to attach here. */
export class ChatFileError extends ChatError {}

const owned = (personId: string, id: string) =>
  and(eq(chatConversations.id, id), eq(chatConversations.personId, personId));

const CONVERSATION = {
  id: chatConversations.id,
  title: chatConversations.title,
  lastMessageAt: chatConversations.lastMessageAt,
};

const FILE = {
  id: chatFiles.id,
  name: chatFiles.name,
  kind: sql<ChatFileKind>`${chatFiles.kind}`,
  size: chatFiles.size,
};

/** The person's conversations, the most recent first. */
export async function listConversations(
  db: Executor,
  personId: string,
  limit = 100,
): Promise<ChatConversation[]> {
  return db
    .select(CONVERSATION)
    .from(chatConversations)
    .where(eq(chatConversations.personId, personId))
    .orderBy(desc(chatConversations.lastMessageAt))
    .limit(limit);
}

export async function getConversation(
  db: Executor,
  personId: string,
  id: string,
): Promise<{ conversation: ChatConversation; messages: ChatMessage[] } | undefined> {
  const [conversation] = await db
    .select(CONVERSATION)
    .from(chatConversations)
    .where(owned(personId, id));
  if (!conversation) return undefined;
  const rows = await db
    .select()
    .from(chatMessages)
    .where(eq(chatMessages.conversationId, id))
    .orderBy(asc(chatMessages.id));
  const files = await db
    .select({ messageId: chatFiles.messageId, file: FILE })
    .from(chatFiles)
    .innerJoin(chatMessages, eq(chatMessages.id, chatFiles.messageId))
    .where(eq(chatMessages.conversationId, id))
    .orderBy(asc(chatFiles.createdAt), asc(chatFiles.id));
  return {
    conversation,
    messages: rows.map((row) => ({
      id: row.id,
      role: row.role as ChatMessage['role'],
      text: row.text,
      status: row.status as ChatAnswerStatus,
      tools: row.tools as ChatToolUse[],
      files: files.filter((f) => f.messageId === row.id).map((f) => f.file),
      createdAt: row.createdAt,
    })),
  };
}

export interface NewQuestion {
  personId: string;
  text: string;
  /** Without it a new conversation starts, titled with the question. */
  conversationId?: string;
  /** A question of the conversation to replace, together with everything after it. */
  replaces?: number;
  /** Uploaded files to attach; also those of the replaced question that stay. */
  files?: string[];
}

const TITLE_LENGTH = 80;

/** Stores a question and returns its conversation with all messages up to it. */
export async function addQuestion(
  db: Executor,
  question: NewQuestion,
  now: Date = new Date(),
): Promise<{ conversation: ChatConversation; messages: ChatMessage[] }> {
  const { personId, text, conversationId, replaces } = question;
  const files = [...new Set(question.files ?? [])];
  return db.transaction(async (tx) => {
    let id = conversationId;
    if (id === undefined) {
      const line = text.replace(/\s+/g, ' ').trim();
      const title = line.length > TITLE_LENGTH ? `${line.slice(0, TITLE_LENGTH - 1)}…` : line;
      const [created] = await tx
        .insert(chatConversations)
        .values({ personId, title, createdAt: now, lastMessageAt: now })
        .returning({ id: chatConversations.id });
      if (!created) throw new Error('insert returned no row');
      id = created.id;
    } else {
      const [updated] = await tx
        .update(chatConversations)
        .set({ lastMessageAt: now })
        .where(owned(personId, id))
        .returning({ id: chatConversations.id });
      if (!updated) throw new ChatError('There is no such conversation.');
      if (replaces !== undefined) {
        const [target] = await tx
          .select({ role: chatMessages.role })
          .from(chatMessages)
          .where(and(eq(chatMessages.conversationId, id), eq(chatMessages.id, replaces)));
        if (target?.role !== 'user') throw new ChatError('There is no such question.');
        // Files that stay are taken off the old question, which takes the others with it.
        if (files.length > 0) {
          await tx
            .update(chatFiles)
            .set({ messageId: null })
            .where(and(eq(chatFiles.messageId, replaces), inArray(chatFiles.id, files)));
        }
        await tx
          .delete(chatMessages)
          .where(and(eq(chatMessages.conversationId, id), gte(chatMessages.id, replaces)));
      }
    }
    const [message] = await tx
      .insert(chatMessages)
      .values({ conversationId: id, role: 'user', text, status: 'done', createdAt: now })
      .returning({ id: chatMessages.id });
    if (files.length > 0) {
      const attached = await tx
        .update(chatFiles)
        .set({ messageId: message?.id })
        .where(
          and(
            inArray(chatFiles.id, files),
            eq(chatFiles.personId, personId),
            isNull(chatFiles.messageId),
          ),
        )
        .returning({ id: chatFiles.id });
      if (attached.length < files.length) throw new ChatFileError('An attachment is gone.');
    }
    const found = await getConversation(tx, personId, id);
    if (!found) throw new Error(`conversation ${id} disappeared`);
    return found;
  });
}

/** Uploads a person can have without asking about them; the oldest make room for new ones. */
const MAX_UNASKED_FILES = 20;

/** Stores an uploaded file until a question attaches it. */
export async function addChatFile(
  db: Executor,
  personId: string,
  file: Omit<ChatFileContent, 'id' | 'size'>,
  now: Date = new Date(),
): Promise<ChatFile> {
  return db.transaction(async (tx) => {
    const [stored] = await tx
      .insert(chatFiles)
      .values({ ...file, personId, size: file.data.length, createdAt: now })
      .returning(FILE);
    if (!stored) throw new Error('insert returned no row');
    const extra = await tx
      .select({ id: chatFiles.id })
      .from(chatFiles)
      .where(and(eq(chatFiles.personId, personId), isNull(chatFiles.messageId)))
      .orderBy(desc(chatFiles.createdAt), desc(chatFiles.id))
      .offset(MAX_UNASKED_FILES);
    if (extra.length > 0) {
      await tx.delete(chatFiles).where(
        inArray(
          chatFiles.id,
          extra.map((f) => f.id),
        ),
      );
    }
    return stored;
  });
}

/** The person's files with these ids, with their content. */
export async function getChatFiles(
  db: Executor,
  personId: string,
  ids: string[],
): Promise<ChatFileContent[]> {
  if (ids.length === 0) return [];
  return db
    .select({ ...FILE, mediaType: chatFiles.mediaType, data: chatFiles.data })
    .from(chatFiles)
    .where(and(eq(chatFiles.personId, personId), inArray(chatFiles.id, ids)));
}

/** Deletes files whose question was not asked within a day. */
export async function deleteUnaskedFiles(db: Executor, now: Date = new Date()): Promise<void> {
  const before = new Date(now.getTime() - 24 * 60 * 60_000);
  await db
    .delete(chatFiles)
    .where(and(isNull(chatFiles.messageId), lt(chatFiles.createdAt, before)));
}

export interface FinishedAnswer {
  personId: string;
  conversationId: string;
  text: string;
  status: ChatAnswerStatus;
  tools: ChatToolUse[];
  model: string;
  usage: {
    inputTokens: number;
    outputTokens: number;
    cacheWriteTokens: number;
    cacheReadTokens: number;
  };
  costUsd: number;
}

/**
 * Stores an answer and what it cost. Returns the message id, or undefined when the
 * conversation was deleted in the meantime; the cost is recorded either way.
 */
export async function addAnswer(
  db: Executor,
  answer: FinishedAnswer,
  now: Date = new Date(),
): Promise<number | undefined> {
  return db.transaction(async (tx) => {
    await tx.insert(chatUsage).values({
      personId: answer.personId,
      model: answer.model,
      ...answer.usage,
      costUsd: answer.costUsd,
      createdAt: now,
    });
    const [conversation] = await tx
      .update(chatConversations)
      .set({ lastMessageAt: now })
      .where(owned(answer.personId, answer.conversationId))
      .returning({ id: chatConversations.id });
    if (!conversation) return undefined;
    const [message] = await tx
      .insert(chatMessages)
      .values({
        conversationId: conversation.id,
        role: 'assistant',
        text: answer.text,
        status: answer.status,
        tools: answer.tools,
        createdAt: now,
      })
      .returning({ id: chatMessages.id });
    return message?.id;
  });
}

export async function renameConversation(
  db: Executor,
  personId: string,
  id: string,
  title: string,
): Promise<boolean> {
  const rows = await db
    .update(chatConversations)
    .set({ title })
    .where(owned(personId, id))
    .returning({ id: chatConversations.id });
  return rows.length > 0;
}

export async function deleteConversation(
  db: Executor,
  personId: string,
  id: string,
): Promise<boolean> {
  const rows = await db
    .delete(chatConversations)
    .where(owned(personId, id))
    .returning({ id: chatConversations.id });
  return rows.length > 0;
}

/** Deletes conversations of everyone whose last message is older than `days`. */
export async function deleteOldConversations(
  db: Executor,
  days: number,
  now: Date = new Date(),
): Promise<number> {
  const before = new Date(now.getTime() - days * 24 * 60 * 60_000);
  const rows = await db
    .delete(chatConversations)
    .where(lt(chatConversations.lastMessageAt, before))
    .returning({ id: chatConversations.id });
  return rows.length;
}

/** What chats have cost since the start of the month (UTC). */
export async function monthlyChatSpendUsd(db: Executor, now: Date = new Date()): Promise<number> {
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const [row] = await db
    .select({ total: sql<number>`coalesce(sum(${chatUsage.costUsd}), 0)::float8` })
    .from(chatUsage)
    .where(gte(chatUsage.createdAt, monthStart));
  return row?.total ?? 0;
}
