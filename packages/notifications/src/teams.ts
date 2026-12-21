import type { Channel, OutgoingMessage } from './channel.js';
import { PermanentDeliveryError } from './channel.js';

export interface TeamsChannelOptions {
  /** Channel name in the outbox, e.g. `teams:shop-frontend`. */
  name: string;
  /**
   * The URL of a Teams Workflows webhook ("Post to a channel when a webhook request is
   * received"); it decides the team and channel.
   */
  webhookUrl: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/** A person to @mention: what the card shows and the Entra user principal name. */
export interface TeamsMention {
  name: string;
  upn?: string;
}

/**
 * Recipients of a Teams message are kept in the outbox as `Name <upn>`, or just the name
 * for someone without `teams.upn`, so the outbox stays plain text for every channel.
 */
export function teamsRecipient({ name, upn }: TeamsMention): string {
  return upn ? `${name} <${upn}>` : name;
}

export function parseTeamsRecipient(recipient: string): TeamsMention {
  const match = /^(.*\S)\s*<([^<>\s]+@[^<>\s]+)>$/.exec(recipient);
  return match?.[1] && match[2] ? { name: match[1], upn: match[2] } : { name: recipient };
}

/** Teams rejects messages over about 28 KB; the details are cut well before that. */
const MAX_DETAILS = 20_000;

type Color = 'attention' | 'warning' | 'good' | 'default';

/** The headline's color from its label: `[CRITICAL]`, `[NOW HIGH]`, `[RESOLVED]`. */
function colorOf(label: string): Color {
  if (label.includes('RESOLVED')) return 'good';
  if (/CRITICAL|HIGH/.test(label)) return 'attention';
  if (/MEDIUM|LOW/.test(label)) return 'warning';
  return 'default';
}

/**
 * The Teams form of a message: an Adaptive Card with the @mentions, the headline and the
 * details. Headline and details are text runs, which Teams shows as written instead of
 * reading them as Markdown, so `<you>` or `*` in them stay as they are.
 */
export function teamsPayload(message: OutgoingMessage) {
  const headline = message.subject.replace(/^\[Peregrine\] /, '');
  const label = /^\[([^\]]+)\]/.exec(headline)?.[1] ?? '';
  // The signature explains email delivery; the channel itself says where this comes from.
  const body = message.text.split('\n-- \n')[0]?.trimEnd() ?? '';
  const cut = body.length > MAX_DETAILS ? `${body.slice(0, MAX_DETAILS - 1)}…` : body;
  // Teams collapses runs of spaces; no-break spaces keep the columns and indentation.
  const details = cut.replace(/^ +| {2,}/gm, (spaces) => '\u00a0'.repeat(spaces.length));

  const people = message.to.map(parseTeamsRecipient);
  const mentioned = people.filter((p): p is Required<TeamsMention> => p.upn !== undefined);
  const named = people.map((p) => (p.upn ? `<at>${p.name}</at>` : p.name));

  const card = {
    $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
    type: 'AdaptiveCard',
    version: '1.4',
    msteams: {
      width: 'Full',
      entities: mentioned.map((p) => ({
        type: 'mention',
        text: `<at>${p.name}</at>`,
        mentioned: { id: p.upn, name: p.name },
      })),
    },
    body: [
      ...(named.length > 0 ? [{ type: 'TextBlock', text: named.join(', '), wrap: true }] : []),
      {
        type: 'RichTextBlock',
        inlines: [
          {
            type: 'TextRun',
            text: headline,
            weight: 'Bolder',
            size: 'Medium',
            color: colorOf(label),
          },
        ],
      },
      {
        type: 'RichTextBlock',
        inlines: [{ type: 'TextRun', text: details, fontType: 'Monospace' }],
      },
    ],
  };

  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        contentUrl: null,
        content: card,
      },
    ],
  };
}

/**
 * Answers a retry cannot fix: the request is malformed, or the webhook was deleted,
 * turned off or is not allowed. Throttling (429) and server errors are retried.
 */
const PERMANENT_STATUS = new Set([400, 401, 403, 404, 410, 413]);

/** Posts messages to a Teams channel through a Workflows webhook. */
export function createTeamsChannel(options: TeamsChannelOptions): Channel {
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 30_000;
  return {
    name: options.name,
    async send(message) {
      const response = await doFetch(options.webhookUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'peregrine' },
        body: JSON.stringify(teamsPayload(message)),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.ok) return;
      const reason = (await response.text()).trim().slice(0, 300);
      const error = `Teams answered ${response.status}${reason ? ` ${reason}` : ''}`;
      throw PERMANENT_STATUS.has(response.status)
        ? new PermanentDeliveryError(error)
        : new Error(error);
    },
  };
}
