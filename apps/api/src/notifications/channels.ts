import type { LoggerService } from '@nestjs/common';
import type { LoadedConfig } from '@peregrine/config';
import { type Channel, createEmailChannel, createSlackChannel } from '@peregrine/notifications';
import { resolveSecret } from '../runtime/secrets.js';

/**
 * Channels from the configuration, by the name the outbox uses: `email` from
 * peregrine.yaml and `slack:<project>` for each project with a Slack webhook. A channel
 * whose secret is missing is left out and logged; its messages retry, then fail.
 */
export function createChannels(
  config: LoadedConfig,
  env: Record<string, string | undefined>,
  logger: LoggerService,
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

  for (const project of config.projects) {
    const slack = project.project.notifications.slack;
    if (!slack) continue;
    const name = `slack:${project.id}`;
    const webhookUrl = resolveSecret(slack.webhook, env);
    if (!webhookUrl) {
      logger.warn(
        `${name} is off: ${slack.webhook} is not set in the environment`,
        'Notifications',
      );
      continue;
    }
    channels.set(name, createSlackChannel({ name, webhookUrl }));
  }
  return channels;
}
