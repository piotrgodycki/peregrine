/** A message ready to go out on one channel. */
export interface OutgoingMessage {
  to: string[];
  cc: string[];
  subject: string;
  text: string;
}

/**
 * Carries messages to people: email and Slack, and Teams later, so routing and the
 * outbox do not change.
 */
export interface Channel {
  readonly name: string;
  send(message: OutgoingMessage): Promise<void>;
  close?(): Promise<void> | void;
}

/** A failure no retry can fix, such as a removed webhook: the message fails at once. */
export class PermanentDeliveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentDeliveryError';
  }
}
