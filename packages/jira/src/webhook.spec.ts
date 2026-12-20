import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseJiraIssueEvent, verifyJiraSignature } from './webhook.js';

const body = '{"webhookEvent":"jira:issue_updated"}';
const sign = (payload: string, secret: string) =>
  `sha256=${createHmac('sha256', secret).update(payload).digest('hex')}`;

describe('verifyJiraSignature', () => {
  it('accepts the HMAC-SHA256 of the raw body', () => {
    expect(verifyJiraSignature(body, sign(body, 's3cret'), 's3cret')).toBe(true);
    expect(verifyJiraSignature(Buffer.from(body), sign(body, 's3cret'), 's3cret')).toBe(true);
  });

  it('refuses another secret, another body, a missing header and other methods', () => {
    expect(verifyJiraSignature(body, sign(body, 'other'), 's3cret')).toBe(false);
    expect(verifyJiraSignature(`${body} `, sign(body, 's3cret'), 's3cret')).toBe(false);
    expect(verifyJiraSignature(body, undefined, 's3cret')).toBe(false);
    const sha1 = `sha1=${createHmac('sha1', 's3cret').update(body).digest('hex')}`;
    expect(verifyJiraSignature(body, sha1, 's3cret')).toBe(false);
    expect(verifyJiraSignature(body, 'sha256=abc', 's3cret')).toBe(false);
  });
});

describe('parseJiraIssueEvent', () => {
  it('reads the issue key, its status category and who changed it', () => {
    expect(
      parseJiraIssueEvent({
        timestamp: 1_766_188_800_000,
        webhookEvent: 'jira:issue_updated',
        user: { accountId: 'abc', displayName: 'Anna Nowak' },
        issue: {
          id: '10001',
          key: 'SHOP-12',
          fields: {
            summary: 'Memory above 90%',
            status: { name: 'Done', statusCategory: { id: 3, key: 'done', name: 'Done' } },
          },
        },
        changelog: { items: [{ field: 'status', fromString: 'To Do', toString: 'Done' }] },
      }),
    ).toEqual({
      event: 'jira:issue_updated',
      issueKey: 'SHOP-12',
      statusCategory: 'done',
      actor: 'Anna Nowak',
    });
  });

  it('ignores events that are not about issues', () => {
    expect(parseJiraIssueEvent({ webhookEvent: 'comment_created', comment: {} })).toBeUndefined();
    expect(parseJiraIssueEvent({ hello: 'world' })).toBeUndefined();
  });
});
