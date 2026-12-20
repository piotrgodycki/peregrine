import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { currentSession } from '../../lib/session';
import { signIn } from '../actions';

export const metadata: Metadata = { title: 'Sign in' };

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (await currentSession()) redirect('/');
  const { error } = await searchParams;
  return (
    <section className="sign-in">
      <h1>Sign in</h1>
      <p className="muted">
        Use your person token. An administrator creates one with{' '}
        <code>peregrine person token create &lt;person&gt;</code>.
      </p>
      {error && (
        <p className="error" role="alert">
          That token is not valid. It may have been revoked.
        </p>
      )}
      <form action={signIn}>
        <label htmlFor="token">Person token</label>
        <input
          id="token"
          name="token"
          type="password"
          autoComplete="off"
          placeholder="pgp_…"
          required
        />
        <button type="submit">Sign in</button>
      </form>
    </section>
  );
}
