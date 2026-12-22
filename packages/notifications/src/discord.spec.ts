import { describe, expect, it } from 'vitest';
import { PermanentDeliveryError } from './channel.js';
import { createDiscordChannel, discordPayload, escapeDiscord } from './discord.js';

const message = {
  to: ['<@80351110224678913>', 'Ola'],
  cc: [],
  subject: '[Peregrine] [CRITICAL] shop-frontend: checkout_worker is failed on web-2',
  text: [
    'A critical incident was opened in Shop frontend.',
    '',
    'Take it:    peregrine incidents ack 1 --by <you>',
    '',
    '-- ',
    'Peregrine. You get this as an owner of the project in a role the rule notifies.',
  ].join('\n'),
};

describe('escapeDiscord', () => {
  it('keeps Markdown characters as they are written', () => {
    expect(escapeDiscord('a_b *c* ~d~ `e` |f| \\g')).toBe(
      'a\\_b \\*c\\* \\~d\\~ \\`e\\` \\|f\\| \\\\g',
    );
  });
});

describe('discordPayload', () => {
  it('mentions the owners with an ID, names the others and allows only those mentions', () => {
    const payload = discordPayload(message);
    expect(payload.content).toBe(
      '<@80351110224678913> Ola\n**[CRITICAL] shop-frontend: checkout\\_worker is failed on web-2**',
    );
    expect(payload.allowed_mentions).toEqual({ parse: [], users: ['80351110224678913'] });
    expect(payload.username).toBe('Peregrine');
  });

  it('puts the details without the signature in a code block, colored by what happened', () => {
    const [embed] = discordPayload(message).embeds;
    expect(embed?.description).toBe(
      '```\nA critical incident was opened in Shop frontend.\n\nTake it:    peregrine incidents ack 1 --by <you>\n```',
    );
    expect(embed?.color).toBe(0xd13438);

    const resolved = { ...message, subject: '[Peregrine] [RESOLVED] shop-frontend: ok' };
    expect(discordPayload(resolved).embeds[0]?.color).toBe(0x2e8540);
    const medium = { ...message, subject: '[Peregrine] [MEDIUM] shop-frontend: slow' };
    expect(discordPayload(medium).embeds[0]?.color).toBe(0xd08700);
  });

  it('leaves out an empty mention line', () => {
    expect(discordPayload({ ...message, to: [] }).content).toBe(
      '**[CRITICAL] shop-frontend: checkout\\_worker is failed on web-2**',
    );
  });

  it('cannot close the code block early and cuts details Discord would refuse', () => {
    const fenced = discordPayload({ ...message, text: 'before ``` after' });
    expect(fenced.embeds[0]?.description).toBe('```\nbefore `\u200b`` after\n```');

    const long = discordPayload({ ...message, text: 'x'.repeat(10_000) });
    const description = long.embeds[0]?.description ?? '';
    expect(description.length).toBeLessThanOrEqual(4096);
    expect(description.endsWith('…\n```')).toBe(true);
  });
});

describe('createDiscordChannel', () => {
  const webhookUrl = 'https://discord.com/api/webhooks/1/token';

  function fakeFetch(status: number, body = '') {
    const calls: { url: string; body: unknown }[] = [];
    const fetch = (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : input.toString();
      calls.push({ url, body: JSON.parse(init?.body as string) });
      return Promise.resolve(new Response(status === 204 ? null : body, { status }));
    };
    return { calls, fetch };
  }

  it('posts the message to the webhook', async () => {
    const { calls, fetch } = fakeFetch(204);
    const discord = createDiscordChannel({ name: 'discord:shop-frontend', webhookUrl, fetch });
    await discord.send(message);
    expect(discord.name).toBe('discord:shop-frontend');
    expect(calls).toEqual([{ url: webhookUrl, body: discordPayload(message) }]);
  });

  it('fails for good when the webhook is gone and retries when Discord is busy', async () => {
    const gone = createDiscordChannel({
      name: 'd',
      webhookUrl,
      fetch: fakeFetch(404, '{"message": "Unknown Webhook", "code": 10015}').fetch,
    });
    await expect(gone.send(message)).rejects.toThrow(PermanentDeliveryError);
    await expect(gone.send(message)).rejects.toThrow('Discord answered 404');

    const busy = createDiscordChannel({
      name: 'd',
      webhookUrl,
      fetch: fakeFetch(429, '{"retry_after": 1.5}').fetch,
    });
    const error = await busy.send(message).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(PermanentDeliveryError);
  });
});
