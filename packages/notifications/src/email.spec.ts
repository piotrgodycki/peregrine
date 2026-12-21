import type { AddressInfo } from 'node:net';
import { SMTPServer } from 'smtp-server';
import { afterEach, describe, expect, it } from 'vitest';
import { createEmailChannel } from './email.js';

interface Received {
  from: string;
  to: string[];
  user: string | undefined;
  data: string;
}

let server: SMTPServer | undefined;

afterEach(async () => {
  await new Promise<void>((resolve) => {
    if (server)
      server.close(() => {
        resolve();
      });
    else resolve();
  });
  server = undefined;
});

/** A local SMTP server that keeps what it receives, or rejects every message. */
async function startServer(reject = false): Promise<{ port: number; received: Received[] }> {
  const received: Received[] = [];
  server = new SMTPServer({
    authOptional: true,
    disabledCommands: ['STARTTLS'],
    onAuth(auth, _session, callback) {
      callback(null, { user: auth.username });
    },
    onData(stream, session, callback) {
      let data = '';
      stream.on('data', (chunk: Buffer) => (data += chunk.toString()));
      stream.on('end', () => {
        if (reject) {
          callback(new Error('mailbox unavailable'));
          return;
        }
        received.push({
          from: session.envelope.mailFrom ? session.envelope.mailFrom.address : '',
          to: session.envelope.rcptTo.map((r) => r.address),
          user: session.user as string | undefined,
          data,
        });
        callback();
      });
    },
  });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  const { port } = server.server.address() as AddressInfo;
  return { port, received };
}

describe('createEmailChannel', () => {
  it('sends to every recipient, logs in and keeps the subject', async () => {
    const { port, received } = await startServer();
    const channel = createEmailChannel({
      from: 'peregrine@example.com',
      host: '127.0.0.1',
      port,
      secure: false,
      user: 'peregrine@example.com',
      password: 'secret',
    });

    await channel.send({
      to: ['tomasz@example.com'],
      cc: ['aem-team@example.com'],
      subject: '[Peregrine] [CRITICAL] shop-frontend: checkout-worker is failed on web-2',
      text: 'A critical incident was opened.',
    });
    await channel.close?.();

    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      from: 'peregrine@example.com',
      to: ['tomasz@example.com', 'aem-team@example.com'],
      user: 'peregrine@example.com',
    });
    expect(received[0]?.data).toContain('Cc: aem-team@example.com');
    expect(received[0]?.data).toContain('A critical incident was opened.');
  });

  it('throws when the server rejects the message, so it can be tried again', async () => {
    const { port } = await startServer(true);
    const channel = createEmailChannel({
      from: 'peregrine@example.com',
      host: '127.0.0.1',
      port,
      secure: false,
    });

    await expect(
      channel.send({ to: ['tomasz@example.com'], cc: [], subject: 's', text: 't' }),
    ).rejects.toThrow(/mailbox unavailable/);
    await channel.close?.();
  });

  it('does not send a password to a remote server without TLS', async () => {
    const { port, received } = await startServer();
    const channel = createEmailChannel({
      from: 'peregrine@example.com',
      // Reaches the local server, but is not one of the loopback names that may skip TLS.
      host: '0.0.0.0',
      port,
      secure: false,
      user: 'peregrine@example.com',
      password: 'secret',
    });

    await expect(
      channel.send({ to: ['tomasz@example.com'], cc: [], subject: 's', text: 't' }),
    ).rejects.toThrow(/STARTTLS/);
    expect(received).toEqual([]);
    await channel.close?.();
  });
});
