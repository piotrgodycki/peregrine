import { cookies } from 'next/headers';
import { cache } from 'react';
import { SESSION_COOKIE } from './session';

/*
 * The chat runs in the central service, which has the AI key and may write to the
 * database; the panel has neither. The panel passes requests on with the person's token.
 */

export interface ChatConversation {
  id: string;
  title: string;
  lastMessageAt: string;
}

export type ChatAnswerStatus = 'done' | 'stopped' | 'length' | 'budget' | 'refusal' | 'failed';

export interface ChatFile {
  id: string;
  name: string;
  kind: 'image' | 'pdf' | 'text';
  /** Bytes. */
  size: number;
}

export interface ChatMessage {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  status: ChatAnswerStatus;
  /** Attached to a question. */
  files: ChatFile[];
}

export interface ChatStatus {
  available: boolean;
  projects: { id: string; name: string }[];
}

/** Sends a request to the chat of the central service as the signed-in person. */
export async function chatRequest(
  path: string,
  { contentType, ...init }: RequestInit & { contentType?: string } = {},
): Promise<Response> {
  const base = process.env.PEREGRINE_API_URL;
  if (!base) throw new Error('Set PEREGRINE_API_URL for the chat.');
  const token = (await cookies()).get(SESSION_COOKIE)?.value ?? '';
  return fetch(new URL(`/v1/chat${path}`, base), {
    ...init,
    cache: 'no-store',
    headers: {
      'content-type': contentType ?? 'application/json',
      authorization: `Bearer ${token}`,
    },
  });
}

const OFF: ChatStatus = { available: false, projects: [] };

/** Whether there is a chat to show. An unreachable central service only hides it. */
export const chatStatus = cache(async (): Promise<ChatStatus> => {
  if (!process.env.PEREGRINE_API_URL) return OFF;
  try {
    const response = await chatRequest('', { signal: AbortSignal.timeout(2_000) });
    return response.ok ? ((await response.json()) as ChatStatus) : OFF;
  } catch {
    return OFF;
  }
});

export async function chatConversations(): Promise<ChatConversation[]> {
  const response = await chatRequest('/conversations');
  if (!response.ok) throw new Error(`The central service answered ${response.status}`);
  return ((await response.json()) as { conversations: ChatConversation[] }).conversations;
}

export async function chatConversation(
  id: string,
): Promise<{ conversation: ChatConversation; messages: ChatMessage[] } | undefined> {
  const response = await chatRequest(`/conversations/${encodeURIComponent(id)}`);
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`The central service answered ${response.status}`);
  return (await response.json()) as { conversation: ChatConversation; messages: ChatMessage[] };
}
