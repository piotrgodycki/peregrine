import type { Channel, OutgoingMessage } from './channel.js';
import { PermanentDeliveryError } from './channel.js';

export interface DiscordChannelOptions {
  /** Channel name in the outbox, e.g. `discord:shop-frontend`. */
  name: string;
  /** The channel webhook URL (Channel settings → Integrations → Webhooks). */
  webhookUrl: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/** Discord refuses an embed description over 4096 characters. */
const MAX_DESCRIPTION = 4096;
const FENCE = '```';

/** Embed colors: red for critical and high, amber for medium and low, green for resolved. */
const COLORS = { attention: 0xd13438, warning: 0xd08700, good: 0x2e8540, neutral: 0x6b6b6b };

/** The embed color from the headline's label: `[CRITICAL]`, `[NOW HIGH]`, `[RESOLVED]`. */
function colorOf(label: string): number {
  if (label.includes('RESOLVED')) return COLORS.good;
  if (/CRITICAL|HIGH/.test(label)) return COLORS.attention;
  if (/MEDIUM|LOW/.test(label)) return COLORS.warning;
  return COLORS.neutral;
}

/** Characters Discord would read as Markdown, so `checkout_worker` stays as written. */
export function escapeDiscord(text: string): string {
  return text.replace(/[\\*_~`|]/g, (char) => `\\${char}`);
}

/**
 * The Discord form of a message: the mentions and the headline as the message, the
 * details in a code block in a colored embed. `to` holds mentions (`<@80351110224678912>`)
 * or names, ready to post. Only the people named in `to` can be pinged, so text such as
 * `@everyone` in an incident never reaches a whole server.
 */
export function discordPayload(message: OutgoingMessage) {
  const headline = message.subject.replace(/^\[Peregrine\] /, '');
  const label = /^\[([^\]]+)\]/.exec(headline)?.[1] ?? '';
  const mentions = message.to.join(' ');
  const users = message.to.flatMap((to) => /^<@(\d+)>$/.exec(to)?.[1] ?? []);
  // The signature explains email delivery; the channel itself says where this comes from.
  const body = (message.text.split('\n-- \n')[0]?.trimEnd() ?? '').replaceAll(FENCE, '`\u200b``');
  const room = MAX_DESCRIPTION - FENCE.length * 2 - 2;
  const details = body.length > room ? `${body.slice(0, room - 1)}…` : body;

  return {
    username: 'Peregrine',
    content: `${mentions ? `${mentions}\n` : ''}**${escapeDiscord(headline)}**`,
    allowed_mentions: { parse: [], users },
    embeds: [{ description: `${FENCE}\n${details}\n${FENCE}`, color: colorOf(label) }],
  };
}

/**
 * Answers a retry cannot fix: the request is malformed or too large, or the webhook was
 * deleted or its token is wrong. Rate limits (429) and server errors are retried.
 */
const PERMANENT_STATUS = new Set([400, 401, 403, 404, 413]);

/** Posts messages to a Discord channel through a channel webhook. */
export function createDiscordChannel(options: DiscordChannelOptions): Channel {
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 30_000;
  return {
    name: options.name,
    async send(message) {
      const response = await doFetch(options.webhookUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'peregrine' },
        body: JSON.stringify(discordPayload(message)),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.ok) return;
      const reason = (await response.text()).trim().slice(0, 300);
      const error = `Discord answered ${response.status}${reason ? ` ${reason}` : ''}`;
      throw PERMANENT_STATUS.has(response.status)
        ? new PermanentDeliveryError(error)
        : new Error(error);
    },
  };
}
