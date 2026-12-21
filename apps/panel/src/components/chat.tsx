'use client';

import type { Route } from 'next';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import type { ChatAnswerStatus, ChatConversation, ChatMessage } from '../lib/chat-api';
import { chatEvents } from '../lib/chat-stream';
import { ChatAnswer } from './chat-answer';

/** A message on the page; a question has no id until the central service stored it. */
interface ShownMessage extends Omit<ChatMessage, 'id'> {
  id: number | null;
}

interface ChatProps {
  projects: { id: string; name: string }[];
  suggestions: string[];
  initialConversations: ChatConversation[];
  initialId: string | undefined;
  initialMessages: ChatMessage[];
}

const ACTIVITY: Record<string, string> = {
  list_projects: 'Looking at the projects',
  list_incidents: 'Looking for incidents',
  get_incident: 'Reading an incident and its logs',
  get_project: 'Reading about the project',
  get_skill: 'Reading the project’s instructions',
  get_inventory: 'Checking what runs on the servers',
  list_vulnerabilities: 'Checking vulnerabilities',
  find_component: 'Looking for a component',
};

const ENDINGS: Record<ChatAnswerStatus, string | undefined> = {
  done: undefined,
  stopped: 'Stopped.',
  length: 'The answer was too long and is cut here.',
  budget: 'The answer reached its cost limit. Ask something narrower.',
  refusal: 'The AI model declined to answer this.',
  failed: 'The answer failed. Try again in a moment.',
};

const FAILURES: Record<string, string> = {
  busy: 'Your previous question is still being answered.',
  budget_spent: 'The chat has used up its budget for this month.',
  invalid_token: 'You are signed out. Sign in again.',
  not_found: 'This conversation was deleted.',
};

export function Chat(props: ChatProps) {
  const router = useRouter();
  const [conversations, setConversations] = useState(props.initialConversations);
  const [id, setId] = useState(props.initialId);
  const [messages, setMessages] = useState<ShownMessage[]>(props.initialMessages);
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState<number>();
  const [project, setProject] = useState('');
  const [activity, setActivity] = useState<string>();
  const [error, setError] = useState<string>();
  const running = useRef<AbortController>(undefined);
  const input = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const answering = activity !== undefined;

  useEffect(() => () => running.current?.abort(), []);

  // Follows the answer while the person is at the bottom of the page.
  useEffect(() => {
    const { innerHeight, scrollY } = window;
    if (innerHeight + scrollY > document.body.scrollHeight - 240) {
      end.current?.scrollIntoView({ block: 'end' });
    }
  }, [messages, activity]);

  async function ask(text: string, replaces?: number) {
    if (answering || !text.trim()) return;
    const controller = new AbortController();
    running.current = controller;
    const before = messages;
    const kept =
      replaces === undefined
        ? messages
        : messages.slice(
            0,
            messages.findIndex((m) => m.id === replaces),
          );
    setMessages([...kept, { id: null, role: 'user', text: text.trim(), status: 'done' }]);
    setDraft('');
    setEditing(undefined);
    setError(undefined);
    setActivity('Thinking');

    let started = false;
    let ended = false;
    let answer: ShownMessage | undefined;
    // Nothing of a conversation left behind may touch the one shown now.
    const current = () => running.current === controller;
    const show = (change: Partial<ShownMessage>) => {
      const next: ShownMessage = {
        ...(answer ?? { id: null, role: 'assistant', text: '', status: 'done' }),
        ...change,
      };
      const first = answer === undefined;
      answer = next;
      if (current()) setMessages((all) => [...(first ? all : all.slice(0, -1)), next]);
    };

    try {
      const response = await fetch('/api/chat/answers', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          text,
          ...(id ? { conversationId: id } : {}),
          ...(replaces !== undefined ? { replaces } : {}),
          ...(project ? { project } : {}),
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }),
      });
      if (!response.ok || !response.body) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(FAILURES[body.error ?? ''] ?? 'The chat cannot be reached. Try again.');
      }
      for await (const event of chatEvents(response.body)) {
        if (!current()) return;
        if (event.type === 'start') {
          started = true;
          const { conversation, questionId } = event;
          setId(conversation.id);
          window.history.replaceState(null, '', `/chat/${conversation.id}`);
          setConversations((all) => [conversation, ...all.filter((c) => c.id !== conversation.id)]);
          setMessages((all) => all.map((m) => (m.id === null ? { ...m, id: questionId } : m)));
        } else if (event.type === 'tool') {
          setActivity(ACTIVITY[event.tool] ?? 'Looking it up');
        } else if (event.type === 'text') {
          setActivity('Writing');
          show({ text: (answer?.text ?? '') + event.text });
        } else {
          ended = true;
          show({ id: event.messageId, status: event.status });
        }
      }
      if (!ended) show({ status: 'failed' });
    } catch (cause) {
      if (!current()) return;
      if (controller.signal.aborted) {
        show({ status: 'stopped' });
      } else if (started) {
        show({ status: 'failed' });
      } else {
        setMessages(before);
        setDraft(text);
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      if (current()) {
        running.current = undefined;
        setActivity(undefined);
      }
    }
  }

  function startNew() {
    running.current?.abort();
    running.current = undefined;
    setActivity(undefined);
    setId(undefined);
    setMessages([]);
    setDraft('');
    setEditing(undefined);
    setError(undefined);
    router.push('/chat');
    input.current?.focus();
  }

  async function change(conversation: ChatConversation, title?: string) {
    const response = await fetch(`/api/chat/conversations/${conversation.id}`, {
      method: title === undefined ? 'DELETE' : 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(title === undefined ? {} : { title }),
    }).catch(() => undefined);
    if (!response?.ok && response?.status !== 404) {
      setError('The change was not saved. Try again.');
      return;
    }
    setConversations((all) =>
      title === undefined
        ? all.filter((c) => c.id !== conversation.id)
        : all.map((c) => (c.id === conversation.id ? { ...c, title } : c)),
    );
    if (title === undefined && conversation.id === id) startNew();
  }

  function edit(message: ShownMessage) {
    if (message.id === null) return;
    setEditing(message.id);
    setDraft(message.text);
    input.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void ask(draft, editing);
    }
  }

  const lastQuestion = messages.findLast((m) => m.role === 'user');

  return (
    <div className="chat">
      <aside className="chat-list">
        <button type="button" onClick={startNew}>
          New chat
        </button>
        <h2>Your conversations</h2>
        {conversations.length === 0 && <p className="muted">None yet.</p>}
        <ul>
          {conversations.map((conversation) => (
            <ConversationItem
              key={conversation.id}
              conversation={conversation}
              current={conversation.id === id}
              onRename={(title) => void change(conversation, title)}
              onDelete={() => void change(conversation)}
            />
          ))}
        </ul>
        <p className="muted small">Only you see them here. Old ones are deleted.</p>
      </aside>

      <section className="chat-main" aria-label="Conversation">
        {messages.length === 0 && (
          <div className="chat-start">
            <h1>What do you want to know?</h1>
            <p className="muted">
              Ask in your own words, in any language. Answers come from Peregrine’s data.
            </p>
            <div className="chat-suggestions">
              {props.suggestions.map((text) => (
                <button key={text} type="button" onClick={() => void ask(text)}>
                  {text}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((message, index) => (
          <article key={index} className={`chat-message ${message.role}`}>
            {message.role === 'user' ? <p>{message.text}</p> : <ChatAnswer text={message.text} />}
            {message.role === 'assistant' && ENDINGS[message.status] && (
              <p className="muted">{ENDINGS[message.status]}</p>
            )}
            {!answering && (
              <div className="chat-actions">
                {message.text && <CopyButton text={message.text} />}
                {message.role === 'user' && message.id !== null && (
                  <button
                    type="button"
                    className="quiet"
                    onClick={() => {
                      edit(message);
                    }}
                  >
                    Edit
                  </button>
                )}
                {message.role === 'assistant' &&
                  index === messages.length - 1 &&
                  typeof lastQuestion?.id === 'number' && (
                    <button
                      type="button"
                      className="quiet"
                      onClick={() => void ask(lastQuestion.text, lastQuestion.id ?? undefined)}
                    >
                      Try again
                    </button>
                  )}
              </div>
            )}
          </article>
        ))}
        <p className="chat-activity muted" role="status">
          {activity && `${activity}…`}
        </p>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}

        <form
          className="chat-form"
          onSubmit={(event) => {
            event.preventDefault();
            void ask(draft, editing);
          }}
        >
          {editing !== undefined && (
            <p className="muted small">
              Editing a question. The messages after it will be replaced.{' '}
              <button
                type="button"
                className="quiet"
                onClick={() => {
                  setEditing(undefined);
                  setDraft('');
                }}
              >
                Cancel
              </button>
            </p>
          )}
          <label htmlFor="question">Ask about projects, incidents or vulnerabilities</label>
          <textarea
            id="question"
            ref={input}
            rows={2}
            maxLength={8000}
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
            }}
            onKeyDown={onKeyDown}
          />
          <div className="chat-form-row">
            <select
              aria-label="Project"
              value={project}
              onChange={(event) => {
                setProject(event.target.value);
              }}
            >
              <option value="">All projects</option>
              {props.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            {answering ? (
              <button type="button" onClick={() => running.current?.abort()}>
                Stop
              </button>
            ) : (
              <button type="submit" disabled={!draft.trim()}>
                Ask
              </button>
            )}
          </div>
          <p className="muted small">
            The chat only reads. AI can be wrong, so check the linked incident.
          </p>
        </form>
        <div ref={end} />
      </section>
    </div>
  );
}

function ConversationItem({
  conversation,
  current,
  onRename,
  onDelete,
}: {
  conversation: ChatConversation;
  current: boolean;
  onRename: (title: string) => void;
  onDelete: () => void;
}) {
  const [mode, setMode] = useState<'show' | 'rename' | 'delete'>('show');
  const show = () => {
    setMode('show');
  };

  if (mode === 'rename') {
    return (
      <li>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const title = new FormData(event.currentTarget).get('title');
            if (typeof title === 'string' && title.trim()) onRename(title.trim());
            show();
          }}
        >
          <input
            name="title"
            aria-label="Name of the conversation"
            defaultValue={conversation.title}
            maxLength={120}
            autoFocus
          />
          <button type="submit" className="quiet">
            Save
          </button>
          <button type="button" className="quiet" onClick={show}>
            Cancel
          </button>
        </form>
      </li>
    );
  }
  return (
    <li className={current ? 'current' : undefined}>
      <Link
        href={`/chat/${conversation.id}` as Route}
        aria-current={current ? 'page' : undefined}
        prefetch={false}
      >
        {conversation.title}
      </Link>
      {mode === 'delete' ? (
        <div>
          <button type="button" className="quiet danger" onClick={onDelete}>
            Delete for good
          </button>
          <button type="button" className="quiet" onClick={show}>
            Cancel
          </button>
        </div>
      ) : (
        <div>
          <button
            type="button"
            className="quiet"
            onClick={() => {
              setMode('rename');
            }}
          >
            Rename
          </button>
          <button
            type="button"
            className="quiet"
            onClick={() => {
              setMode('delete');
            }}
          >
            Delete
          </button>
        </div>
      )}
    </li>
  );
}

function CopyButton({ text }: { text: string }) {
  const [label, setLabel] = useState('Copy');
  return (
    <button
      type="button"
      className="quiet"
      onClick={() => {
        navigator.clipboard.writeText(text).then(
          () => {
            setLabel('Copied');
          },
          () => {
            setLabel('Copying failed');
          },
        );
        setTimeout(() => {
          setLabel('Copy');
        }, 2_000);
      }}
    >
      {label}
    </button>
  );
}
