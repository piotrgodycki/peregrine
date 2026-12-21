import { createTransport } from 'nodemailer';
import type { Channel, OutgoingMessage } from './channel.js';

export interface EmailChannelOptions {
  from: string;
  host: string;
  port: number;
  /**
   * TLS from the start (port 465); otherwise STARTTLS, which is required when there is a
   * login, so that nobody on the way can strip it and read the password.
   */
  secure: boolean;
  user?: string;
  password?: string;
  /** Gives up on an unresponsive server so a retry can try again later. */
  timeoutMs?: number;
}

/** A mail server on the same machine, where nobody can listen in. */
const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1']);

/** Sends messages over SMTP. A rejected or unreachable server makes `send` throw. */
export function createEmailChannel(options: EmailChannelOptions): Channel {
  const timeout = options.timeoutMs ?? 30_000;
  const transport = createTransport({
    host: options.host,
    port: options.port,
    secure: options.secure,
    requireTLS: options.user !== undefined && !LOOPBACK.has(options.host),
    ...(options.user ? { auth: { user: options.user, pass: options.password ?? '' } } : {}),
    connectionTimeout: timeout,
    greetingTimeout: timeout,
    socketTimeout: timeout,
  });

  return {
    name: 'email',
    async send(message: OutgoingMessage): Promise<void> {
      await transport.sendMail({
        from: options.from,
        to: message.to,
        ...(message.cc.length > 0 ? { cc: message.cc } : {}),
        subject: message.subject,
        text: message.text,
      });
    },
    close() {
      transport.close();
    },
  };
}
