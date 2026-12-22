import type { LoggerService } from '@nestjs/common';
import type { LoadedConfig } from '@peregrine/config';
import {
  type Channel,
  createDiscordChannel,
  createEmailChannel,
  createSlackChannel,
} from '@peregrine/notifications';
import { resolveSecret } from '../runtime/secrets.js';

/**
 * Channels from the configuration, by the name the outbox uses: `email` from
 * peregrine.yaml, `slack:<project>` and `discord:<project>` for each project with a Slack
 * or Discord webhook, and `discord:reports` for the monthly report. A channel whose secret is
 * missing is left out and logged; its messages retry, then fail.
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

  const webhook = (name: string, secret: string): string | undefined => {
    const url = resolveSecret(secret, env);
    if (!url)
      logger.warn(`${name} is off: ${secret} is not set in the environment`, 'Notifications');
    return url;
  };

  for (const project of config.projects) {
    const { slack, discord } = project.project.notifications;
    if (slack) {
      const name = `slack:${project.id}`;
      const webhookUrl = webhook(name, slack.webhook);
      if (webhookUrl) channels.set(name, createSlackChannel({ name, webhookUrl }));
    }
    if (discord) {
      const name = `discord:${project.id}`;
      const webhookUrl = webhook(name, discord.webhook);
      if (webhookUrl) channels.set(name, createDiscordChannel({ name, webhookUrl }));
    }
  }

  const reportsDiscord = config.peregrine.reports?.discord;
  if (reportsDiscord) {
    const name = 'discord:reports';
    const webhookUrl = webhook(name, reportsDiscord.webhook);
    if (webhookUrl) channels.set(name, createDiscordChannel({ name, webhookUrl }));
  }
  return channels;
}
