'use server';

import { findPersonByToken } from '@peregrine/db';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { database } from '../lib/db';
import { SESSION_COOKIE, SESSION_MAX_AGE_SECONDS, secureCookies } from '../lib/session';

/** Signs in with a person token and keeps it in an HTTP-only cookie. */
export async function signIn(formData: FormData): Promise<void> {
  const token = formData.get('token');
  const person =
    typeof token === 'string' ? await findPersonByToken(database(), token.trim()) : undefined;
  if (!person || typeof token !== 'string') redirect('/sign-in?error=invalid');
  (await cookies()).set(SESSION_COOKIE, token.trim(), {
    httpOnly: true,
    secure: secureCookies(),
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
  redirect('/');
}

export async function signOut(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
  redirect('/sign-in');
}
