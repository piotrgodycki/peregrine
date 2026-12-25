import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import type { ReactNode } from 'react';
import { Sidebar } from '../components/sidebar';
import { ThemeSwitch } from '../components/theme-switch';
import { chatStatus } from '../lib/chat-api';
import { projectSummaries } from '../lib/data';
import { countOpen, worstSeverity } from '../lib/format';
import { currentSession } from '../lib/session';
import { parseTheme, THEME_COOKIE } from '../lib/theme';
import { signOut } from './actions';
import './tokens.css';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Peregrine', template: '%s · Peregrine' },
  description: 'Read-only view of projects, servers, incidents and the deployed configuration.',
  robots: { index: false, follow: false },
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const session = await currentSession();
  const theme = parseTheme((await cookies()).get(THEME_COOKIE)?.value);
  const [projects, chat] = session
    ? await Promise.all([projectSummaries(), chatStatus()])
    : [[], undefined];
  return (
    <html lang="en" data-theme={theme === 'system' ? undefined : theme}>
      <body className={session ? 'signed-in' : 'signed-out'}>
        {session && (
          <>
            <a href="#content" className="skip">
              Skip to content
            </a>
            <Sidebar
              projects={projects.map((p) => ({
                id: p.id,
                name: p.name,
                worst: worstSeverity(p.openIncidents),
              }))}
              openIncidents={projects.reduce((sum, p) => sum + countOpen(p.openIncidents), 0)}
              chat={chat?.available ?? false}
            >
              <ThemeSwitch initial={theme} />
              <form action={signOut} className="who">
                <span>{session.name}</span>
                <button type="submit">Sign out</button>
              </form>
            </Sidebar>
          </>
        )}
        <main id="content">{children}</main>
      </body>
    </html>
  );
}
