/** A message ready to go out on one channel. */
export interface OutgoingMessage {
  to: string[];
  cc: string[];
  subject: string;
  text: string;
}

/**
 * Carries messages to people. Email is the first channel; Teams implements the same
 * interface later, so routing and the outbox do not change.
 */
export interface Channel {
  readonly name: string;
  send(message: OutgoingMessage): Promise<void>;
  close?(): Promise<void> | void;
}
