import { describe, expect, it } from 'vitest';
import { PermanentDeliveryError } from './channel.js';
import { createSlackChannel, escapeSlack, slackPayload } from './slack.js';

const message = {
  to: ['<@U04TOMASZ01>', 'Ola'],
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

describe('slackPayload', () => {
  it('mentions the owners above the headline and keeps the details in a code block', () => {
    expect(slackPayload(message)).toEqual({
      text: '<@U04TOMASZ01> Ola [CRITICAL] shop-frontend: checkout-worker is failed on web-2',
      blocks: [
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: '<@U04TOMASZ01> Ola\n*[CRITICAL] shop-frontend: checkout-worker is failed on web-2*',
          },
        },
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: '```A critical incident was opened in Shop frontend.\n\nTake it:    peregrine incidents ack 1 --by &lt;you&gt;```',
          },
        },
      ],
    });
  });

  it('stays within the length Slack accepts in a block', () => {
    const long = slackPayload({ ...message, text: 'x'.repeat(10_000) });
    expect(long.blocks[1]?.text.text.length).toBeLessThanOrEqual(3000);
  });

  it('escapes what Slack would read as markup', () => {
    expect(escapeSlack('a < b && c > d')).toBe('a &lt; b &amp;&amp; c &gt; d');
  });
});

describe('createSlackChannel', () => {
  function fakeFetch(status: number, body: string) {
    const calls: { url: string; body: unknown }[] = [];
    const fetch = (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : input.toString();
      calls.push({ url, body: JSON.parse(init?.body as string) });
      return Promise.resolve(new Response(body, { status }));
    };
    return { calls, fetch };
  }

  it('posts the payload to the webhook', async () => {
    const { calls, fetch } = fakeFetch(200, 'ok');
    const slack = createSlackChannel({
      name: 'slack:shop-frontend',
      webhookUrl: 'https://hooks.slack.com/services/T0/B0/x',
      fetch,
    });

    await slack.send(message);

    expect(slack.name).toBe('slack:shop-frontend');
    expect(calls).toEqual([
      { url: 'https://hooks.slack.com/services/T0/B0/x', body: slackPayload(message) },
    ]);
  });

  it('fails for good when Slack says the webhook is gone', async () => {
    const { fetch } = fakeFetch(404, 'no_service');
    const slack = createSlackChannel({ name: 'slack:x', webhookUrl: 'https://h/x', fetch });

    const attempt = slack.send(message);
    await expect(attempt).rejects.toThrow(PermanentDeliveryError);
    await expect(attempt).rejects.toThrow('Slack answered 404 no_service');
  });

  it('leaves other failures to a retry', async () => {
    const { fetch } = fakeFetch(503, 'service unavailable');
    const slack = createSlackChannel({ name: 'slack:x', webhookUrl: 'https://h/x', fetch });

    const attempt = slack.send(message);
    await expect(attempt).rejects.toThrow('Slack answered 503 service unavailable');
    await expect(attempt).rejects.not.toThrow(PermanentDeliveryError);
  });
});
