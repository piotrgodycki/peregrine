import type { LoadedConfig } from '@peregrine/config';
import { type Channel, createEmailChannel } from '@peregrine/notifications';
import { resolveSecret } from '../runtime/secrets.js';

/** Channels configured in peregrine.yaml, by name. */
export function createChannels(
  config: LoadedConfig,
  env: Record<string, string | undefined>,
): Map<string, Channel> {
  const channels = new Map<string, Channel>();
  const email = config.peregrine.channels.email;
  if (email) {
    const { smtp } = email;
    const password = smtp.password === undefined ? undefined : resolveSecret(smtp.password, env);
    channels.set(
      'email',
      createEmailChannel({
        from: email.from,
        host: smtp.host,
        port: smtp.port,
        secure: smtp.secure,
        ...(smtp.user ? { user: smtp.user } : {}),
        ...(password ? { password } : {}),
      }),
    );
  }
  return channels;
}
