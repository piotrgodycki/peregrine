import { createTransport } from 'nodemailer';
import type { Channel, OutgoingMessage } from './channel.js';

export interface EmailChannelOptions {
  from: string;
  host: string;
  port: number;
  /** TLS from the start (port 465); otherwise STARTTLS when the server offers it. */
  secure: boolean;
  user?: string;
  password?: string;
  /** Gives up on an unresponsive server so a retry can try again later. */
  timeoutMs?: number;
}

/** Sends messages over SMTP. A rejected or unreachable server makes `send` throw. */
export function createEmailChannel(options: EmailChannelOptions): Channel {
  const timeout = options.timeoutMs ?? 30_000;
  const transport = createTransport({
    host: options.host,
    port: options.port,
    secure: options.secure,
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
