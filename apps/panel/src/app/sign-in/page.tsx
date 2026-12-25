import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Logo } from '../../components/logo';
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
      <Logo />
      <div className="sign-in-form">
        <h1>Sign in</h1>
        <form action={signIn}>
          <label htmlFor="token">Person token</label>
          <input
            id="token"
            name="token"
            type="password"
            autoComplete="off"
            placeholder="pgp_…"
            aria-describedby={error ? 'token-error' : 'token-hint'}
            aria-invalid={error ? true : undefined}
            required
            autoFocus
          />
          {error && (
            <p className="error" role="alert" id="token-error">
              This token does not work. Check that you copied all of it; if you did, it was revoked.
            </p>
          )}
          <button type="submit">Sign in</button>
        </form>
        <p className="muted small" id="token-hint">
          No token? An administrator creates one with{' '}
          <code>peregrine person token create &lt;person&gt;</code>
        </p>
      </div>
    </section>
  );
}
