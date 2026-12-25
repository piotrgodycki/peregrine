import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { chatConversation, chatConversations, chatStatus } from '../lib/chat-api';
import { requireSession } from '../lib/session';
import { Chat } from './chat';

/** Questions to start with; answers come in the language of the question. */
const SUGGESTIONS = {
  en: [
    'What needs attention today?',
    'Who is working on the open incidents?',
    'Which errors have appeared in the logs today?',
    'Where do we run vulnerable packages?',
  ],
  pl: [
    'Co wymaga dziś uwagi?',
    'Kto zajmuje się otwartymi incydentami?',
    'Jakie błędy pojawiły się dziś w logach?',
    'Gdzie mamy podatne paczki?',
  ],
};

const ABOUT_INCIDENT = {
  en: (incident: number) => `What is behind incident #${incident}, and what should be done first?`,
  pl: (incident: number) => `Co jest przyczyną incydentu #${incident} i od czego zacząć?`,
};

/** A new conversation, or the one with this id. `incident` starts a question about it. */
export async function ChatPage({ id, incident }: { id?: string; incident?: number | undefined }) {
  await requireSession();
  const status = await chatStatus();
  if (!status.available) notFound();
  const [conversations, open] = await Promise.all([
    chatConversations(),
    id ? chatConversation(id) : undefined,
  ]);
  if (id && !open) notFound();
  const polish = (await headers()).get('accept-language')?.toLowerCase().startsWith('pl');
  const language = polish ? 'pl' : 'en';
  return (
    <Chat
      key={id ?? `new/${incident ?? ''}`}
      projects={status.projects}
      suggestions={SUGGESTIONS[language]}
      initialConversations={conversations}
      initialId={id}
      initialMessages={open?.messages ?? []}
      initialDraft={incident === undefined ? '' : ABOUT_INCIDENT[language](incident)}
    />
  );
}
