import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

/**
 * Checks the `X-Hub-Signature` header Jira sends when a webhook has a secret: an
 * HMAC-SHA256 of the raw request body, as `sha256=<hex>`. Other methods are refused,
 * since Jira may add them later and they cannot be checked here.
 */
export function verifyJiraSignature(
  rawBody: Buffer | string,
  header: string | undefined,
  secret: string,
): boolean {
  const match = /^sha256=([0-9a-f]{64})$/i.exec(header?.trim() ?? '');
  if (!match?.[1]) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  const given = Buffer.from(match[1], 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** What Peregrine needs from a Jira issue event. */
export interface JiraIssueEvent {
  event: string;
  issueKey: string;
  /** `new`, `indeterminate` or `done`. */
  statusCategory: string | undefined;
  /** Who made the change, when Jira says. */
  actor: string | undefined;
}

const issueEvent = z.object({
  webhookEvent: z.string(),
  user: z.object({ displayName: z.string().optional() }).optional(),
  issue: z.object({
    key: z.string(),
    fields: z
      .object({
        status: z.object({ statusCategory: z.object({ key: z.string() }) }).optional(),
      })
      .optional(),
  }),
});

/** An issue event, or undefined for any other payload. */
export function parseJiraIssueEvent(payload: unknown): JiraIssueEvent | undefined {
  const parsed = issueEvent.safeParse(payload);
  if (!parsed.success || !parsed.data.webhookEvent.startsWith('jira:issue_')) return undefined;
  const { data } = parsed;
  return {
    event: data.webhookEvent,
    issueKey: data.issue.key,
    statusCategory: data.issue.fields?.status?.statusCategory.key,
    actor: data.user?.displayName,
  };
}
