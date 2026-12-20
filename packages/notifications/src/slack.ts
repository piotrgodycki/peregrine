import type { Channel, OutgoingMessage } from './channel.js';
import { PermanentDeliveryError } from './channel.js';

export interface SlackChannelOptions {
  /** Channel name in the outbox, e.g. `slack:shop-frontend`. */
  name: string;
  /** The incoming webhook URL; it decides the Slack channel. */
  webhookUrl: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/** Slack refuses longer text in a section block. */
const MAX_SECTION = 3000;

/**
 * Answers that a retry cannot fix: a disabled webhook, an archived channel, a blocked
 * post. https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks
 */
const PERMANENT = new Set([
  'action_prohibited',
  'channel_is_archived',
  'channel_not_found',
  'invalid_payload',
  'invalid_token',
  'no_active_hooks',
  'no_service',
  'no_service_id',
  'no_team',
  'posting_to_general_channel_denied',
  'team_disabled',
  'user_not_found',
]);

/** Text Slack would read as markup: `&`, `<` and `>`. */
export function escapeSlack(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * The Slack form of a message: who it is for and the headline on top, the details in a
 * code block. `to` holds mentions (`<@U012AB3CD>`) or names, ready to post.
 */
export function slackPayload(message: OutgoingMessage) {
  const headline = message.subject.replace(/^\[Peregrine\] /, '');
  const mentions = message.to.join(' ');
  // The signature explains email delivery; the channel itself says where this comes from.
  const body = message.text.split('\n-- \n')[0]?.trimEnd() ?? '';
  const room = MAX_SECTION - 6;
  const details = body.length > room ? `${body.slice(0, room - 1)}…` : body;
  return {
    text: `${mentions ? `${mentions} ` : ''}${escapeSlack(headline)}`,
    blocks: [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `${mentions ? `${mentions}\n` : ''}*${escapeSlack(headline)}*`,
        },
      },
      {
        type: 'section',
        text: { type: 'mrkdwn', text: `\`\`\`${escapeSlack(details)}\`\`\`` },
      },
    ],
  };
}

/** Posts messages to a Slack channel through an incoming webhook. */
export function createSlackChannel(options: SlackChannelOptions): Channel {
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 30_000;
  return {
    name: options.name,
    async send(message) {
      const response = await doFetch(options.webhookUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'peregrine' },
        body: JSON.stringify(slackPayload(message)),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.ok) return;
      const reason = (await response.text()).trim();
      const error = `Slack answered ${response.status}${reason ? ` ${reason}` : ''}`;
      throw PERMANENT.has(reason) ? new PermanentDeliveryError(error) : new Error(error);
    },
  };
}
