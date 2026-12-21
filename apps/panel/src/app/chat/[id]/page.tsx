import type { Metadata } from 'next';
import { ChatPage } from '../../../components/chat-page';

export const metadata: Metadata = { title: 'Chat' };

export default async function ConversationPage({ params }: { params: Promise<{ id: string }> }) {
  return <ChatPage id={(await params).id} />;
}
