import type { Metadata } from 'next';
import { ChatPage } from '../../components/chat-page';
import { parseId } from '../../lib/format';

export const metadata: Metadata = { title: 'Chat' };

export default async function NewChatPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { incident } = await searchParams;
  return <ChatPage incident={typeof incident === 'string' ? parseId(incident) : undefined} />;
}
