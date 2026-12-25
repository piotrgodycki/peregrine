import { findPersonByToken, type ProjectAccess, projectAccess } from '@peregrine/db';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { database } from './db';

/*
 * People sign in with their person token (`peregrine person token create`). The token is
 * kept in an HTTP-only cookie and checked against the database on every request, so a
 * revoked token or a person removed from people.yaml loses access at once.
 */

export const SESSION_COOKIE = 'peregrine_session';
export const SESSION_MAX_AGE_SECONDS = 12 * 60 * 60;

export interface Session {
  personId: string;
  name: string;
}

export const currentSession = cache(async (): Promise<Session | undefined> => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return undefined;
  const person = await findPersonByToken(database(), token);
  return person && { personId: person.personId, name: person.name };
});

/** The signed-in person; sends everyone else to the sign-in page. */
export async function requireSession(): Promise<Session> {
  const session = await currentSession();
  if (!session) redirect('/sign-in');
  return session;
}

/** The signed-in person's projects; everything a page shows must be limited to them. */
export const requireAccess = cache(async (): Promise<ProjectAccess> => {
  const { personId } = await requireSession();
  return projectAccess(database(), personId);
});

/** Secure cookies need HTTPS; PANEL_COOKIE_SECURE=false allows plain HTTP on a trusted network. */
export function secureCookies(): boolean {
  return process.env.PANEL_COOKIE_SECURE !== 'false';
}
