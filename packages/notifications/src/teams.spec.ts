import { describe, expect, it } from 'vitest';
import { PermanentDeliveryError } from './channel.js';
import { createTeamsChannel, parseTeamsRecipient, teamsPayload, teamsRecipient } from './teams.js';

const message = {
  to: ['Tomasz Kowalski <tomasz@example.com>', 'Ola'],
  cc: [],
  subject: '[Peregrine] [CRITICAL] shop-frontend: checkout-worker is failed on web-2',
  text: [
    'A critical incident was opened in Shop frontend.',
    '',
    'Take it:    peregrine incidents ack 1 --by <you>',
    '',
    '-- ',
    'Peregrine. You get this as an owner of the project in a role the rule notifies.',
  ].join('\n'),
};

function cardOf(payload: ReturnType<typeof teamsPayload>) {
  const [attachment] = payload.attachments;
  if (!attachment) throw new Error('no attachment');
  return attachment.content;
}

describe('Teams recipients', () => {
  it('keeps the name and the UPN together in one string', () => {
    const tomasz = { name: 'Tomasz Kowalski', upn: 'tomasz@example.com' };
    expect(teamsRecipient(tomasz)).toBe('Tomasz Kowalski <tomasz@example.com>');
    expect(parseTeamsRecipient(teamsRecipient(tomasz))).toEqual(tomasz);
    expect(teamsRecipient({ name: 'Ola' })).toBe('Ola');
    expect(parseTeamsRecipient('Ola')).toEqual({ name: 'Ola' });
    expect(parseTeamsRecipient('Odd <name>')).toEqual({ name: 'Odd <name>' });
  });
});

describe('teamsPayload', () => {
  it('sends an Adaptive Card that mentions the owners with a UPN and names the others', () => {
    const payload = teamsPayload(message);
    expect(payload.type).toBe('message');
    expect(payload.attachments[0]?.contentType).toBe('application/vnd.microsoft.card.adaptive');

    const card = cardOf(payload);
    expect(card.version).toBe('1.4');
    expect(card.msteams.entities).toEqual([
      {
        type: 'mention',
        text: '<at>Tomasz Kowalski</at>',
        mentioned: { id: 'tomasz@example.com', name: 'Tomasz Kowalski' },
      },
    ]);
    expect(card.body).toEqual([
      { type: 'TextBlock', text: '<at>Tomasz Kowalski</at>, Ola', wrap: true },
      {
        type: 'RichTextBlock',
        inlines: [
          {
            type: 'TextRun',
            text: '[CRITICAL] shop-frontend: checkout-worker is failed on web-2',
            weight: 'Bolder',
            size: 'Medium',
            color: 'attention',
          },
        ],
      },
      {
        type: 'RichTextBlock',
        inlines: [
          {
            type: 'TextRun',
            text: 'A critical incident was opened in Shop frontend.\n\nTake it:\u00a0\u00a0\u00a0\u00a0peregrine incidents ack 1 --by <you>',
            fontType: 'Monospace',
          },
        ],
      },
    ]);
  });

  it('colors the headline by what happened and leaves out an empty mention line', () => {
    const resolved = cardOf(
      teamsPayload({ ...message, to: [], subject: '[Peregrine] [RESOLVED] shop: x' }),
    );
    expect(resolved.body).toHaveLength(2);
    expect(resolved.body[0]).toMatchObject({ inlines: [{ color: 'good' }] });
    const medium = cardOf(teamsPayload({ ...message, subject: '[Peregrine] [NOW MEDIUM] s: x' }));
    expect(medium.body[1]).toMatchObject({ inlines: [{ color: 'warning' }] });
    const report = cardOf(teamsPayload({ ...message, subject: '[Peregrine] Monthly report' }));
    expect(report.body[1]).toMatchObject({ inlines: [{ color: 'default' }] });
  });

  it('keeps columns and indentation that Teams would collapse', () => {
    const card = cardOf(teamsPayload({ ...message, text: 'Details:\n  status: failed\nA b' }));
    expect(card.body[2]).toMatchObject({
      inlines: [{ text: 'Details:\n\u00a0\u00a0status: failed\nA b' }],
    });
  });

  it('cuts long details well below the size Teams accepts', () => {
    const card = cardOf(teamsPayload({ ...message, text: 'x'.repeat(50_000) }));
    expect(JSON.stringify(card).length).toBeLessThan(28_000);
  });
});

describe('createTeamsChannel', () => {
  function fakeFetch(status: number, body = '') {
    const calls: { url: string; body: unknown }[] = [];
    const fetch = (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : input.toString();
      calls.push({ url, body: JSON.parse(init?.body as string) });
      return Promise.resolve(new Response(body || null, { status }));
    };
    return { calls, fetch };
  }
  const webhookUrl = 'https://example.webhook.office.com/workflows/1';

  it('posts the card to the webhook', async () => {
    const { calls, fetch } = fakeFetch(202);
    const teams = createTeamsChannel({ name: 'teams:shop-frontend', webhookUrl, fetch });

    await teams.send(message);

    expect(teams.name).toBe('teams:shop-frontend');
    expect(calls).toEqual([{ url: webhookUrl, body: teamsPayload(message) }]);
  });

  it('fails for good when the webhook is gone and retries when Teams is busy', async () => {
    const gone = createTeamsChannel({ name: 't', webhookUrl, fetch: fakeFetch(404).fetch });
    await expect(gone.send(message)).rejects.toBeInstanceOf(PermanentDeliveryError);

    const busy = createTeamsChannel({
      name: 't',
      webhookUrl,
      fetch: fakeFetch(429, 'Too many requests').fetch,
    });
    const error = await busy.send(message).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(PermanentDeliveryError);
    expect((error as Error).message).toBe('Teams answered 429 Too many requests');
  });
});
