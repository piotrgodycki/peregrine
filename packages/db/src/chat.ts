import { and, asc, desc, eq, gte, lt, sql } from 'drizzle-orm';
import type { Executor } from './database.js';
import { chatConversations, chatMessages, chatUsage } from './schema.js';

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

export interface ChatMessage {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  status: ChatAnswerStatus;
  tools: ChatToolUse[];
  createdAt: Date;
}

export class ChatError extends Error {}

const owned = (personId: string, id: string) =>
  and(eq(chatConversations.id, id), eq(chatConversations.personId, personId));

const CONVERSATION = {
  id: chatConversations.id,
  title: chatConversations.title,
  lastMessageAt: chatConversations.lastMessageAt,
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
  return {
    conversation,
    messages: rows.map((row) => ({
      id: row.id,
      role: row.role as ChatMessage['role'],
      text: row.text,
      status: row.status as ChatAnswerStatus,
      tools: row.tools as ChatToolUse[],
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
}

const TITLE_LENGTH = 80;

/** Stores a question and returns its conversation with all messages up to it. */
export async function addQuestion(
  db: Executor,
  question: NewQuestion,
  now: Date = new Date(),
): Promise<{ conversation: ChatConversation; messages: ChatMessage[] }> {
  const { personId, text, conversationId, replaces } = question;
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
        await tx
          .delete(chatMessages)
          .where(and(eq(chatMessages.conversationId, id), gte(chatMessages.id, replaces)));
      }
    }
    await tx
      .insert(chatMessages)
      .values({ conversationId: id, role: 'user', text, status: 'done', createdAt: now });
    const found = await getConversation(tx, personId, id);
    if (!found) throw new Error(`conversation ${id} disappeared`);
    return found;
  });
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
