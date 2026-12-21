import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { chatStatus } from '../lib/chat-api';
import { currentSession } from '../lib/session';
import { signOut } from './actions';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Peregrine', template: '%s · Peregrine' },
  description: 'Read-only view of projects, servers, incidents and the deployed configuration.',
  robots: { index: false, follow: false },
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const session = await currentSession();
  const chat = session && (await chatStatus()).available;
  return (
    <html lang="en">
      <body>
        <header className="topbar">
          <Link href="/" className="brand">
            Peregrine
          </Link>
          {session && (
            <>
              <nav>
                <Link href="/">Projects</Link>
                <Link href="/incidents">Incidents</Link>
                {chat && <Link href="/chat">Chat</Link>}
                <Link href="/config">Configuration</Link>
              </nav>
              <form action={signOut} className="who">
                <span>{session.name}</span>
                <button type="submit" className="link">
                  Sign out
                </button>
              </form>
            </>
          )}
        </header>
        <main>{children}</main>
        <footer className="footnote">
          Read-only. Change projects, people and rules with a pull request to the configuration
          repository.
        </footer>
      </body>
    </html>
  );
}
