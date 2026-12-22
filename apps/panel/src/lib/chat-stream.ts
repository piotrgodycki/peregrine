import type { ChatAnswerStatus, ChatConversation, ChatFile } from './chat-api';

/** What the central service sends while it writes an answer. */
export type ChatEvent =
  | { type: 'start'; conversation: ChatConversation; questionId: number; files: ChatFile[] }
  | { type: 'tool'; tool: string }
  | { type: 'text'; text: string }
  | { type: 'end'; status: ChatAnswerStatus; messageId: number | null };

/** Reads server-sent events, each a JSON `ChatEvent`; comments keep the connection open. */
export async function* chatEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<ChatEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      for (let end = buffer.indexOf('\n\n'); end >= 0; end = buffer.indexOf('\n\n')) {
        const event = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (event.startsWith('data: ')) yield JSON.parse(event.slice(6)) as ChatEvent;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * The panel path of a link in an answer, or undefined for any other address. An answer can
 * quote logs, so a link that leads out of the panel could carry data away on a click.
 */
export function panelPath(
  href: string | undefined,
): `/incidents/${string}` | `/projects/${string}` | undefined {
  const incident = /^\/incidents\/(\d+)$/.exec(href ?? '')?.[1];
  if (incident) return `/incidents/${incident}`;
  const project = /^\/projects\/([a-z0-9-]+)$/.exec(href ?? '')?.[1];
  return project ? `/projects/${project}` : undefined;
}
