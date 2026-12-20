import { describe, expect, it } from 'vitest';
import { adfFromText } from './adf.js';
import { createJiraClient, JiraError } from './client.js';

interface Call {
  method: string;
  url: string;
  authorization: string | null;
  body: unknown;
}

function fakeFetch(handler: (call: Call) => Response) {
  const calls: Call[] = [];
  const fetch = (input: string | URL | Request, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? 'GET',
      url: input instanceof Request ? input.url : String(input),
      authorization: new Headers(init?.headers).get('authorization'),
      body: init?.body ? JSON.parse(init.body as string) : undefined,
    };
    calls.push(call);
    return Promise.resolve(handler(call));
  };
  return { calls, fetch };
}

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

const site = {
  url: 'https://example.atlassian.net',
  user: 'peregrine@example.com',
  apiToken: 'token-1',
};

describe('createIssue', () => {
  it('creates an issue with basic auth and returns its key', async () => {
    const { calls, fetch } = fakeFetch(() =>
      json(
        {
          id: '10001',
          key: 'SHOP-12',
          self: 'https://example.atlassian.net/rest/api/3/issue/10001',
        },
        201,
      ),
    );
    const jira = createJiraClient({ ...site, fetch });

    const issue = await jira.createIssue({
      projectKey: 'SHOP',
      issueType: 'Bug',
      summary: 'Memory above 90%',
      description: adfFromText('Line one'),
      labels: ['peregrine'],
      assigneeAccountId: 'abc',
    });

    expect(issue).toEqual({ key: 'SHOP-12' });
    expect(calls).toEqual([
      {
        method: 'POST',
        url: 'https://example.atlassian.net/rest/api/3/issue',
        authorization: `Basic ${Buffer.from('peregrine@example.com:token-1').toString('base64')}`,
        body: {
          fields: {
            project: { key: 'SHOP' },
            issuetype: { name: 'Bug' },
            summary: 'Memory above 90%',
            description: adfFromText('Line one'),
            labels: ['peregrine'],
            assignee: { accountId: 'abc' },
          },
        },
      },
    ]);
  });

  it('leaves the assignee out when there is none', async () => {
    const { calls, fetch } = fakeFetch(() => json({ id: '1', key: 'SHOP-1' }, 201));
    const jira = createJiraClient({ ...site, fetch });

    await jira.createIssue({
      projectKey: 'SHOP',
      issueType: 'Bug',
      summary: 'x',
      description: adfFromText('x'),
      labels: [],
    });

    const body = calls[0]?.body as { fields: Record<string, unknown> };
    expect(Object.keys(body.fields)).not.toContain('assignee');
  });

  it("explains Jira's errors", async () => {
    const { fetch } = fakeFetch(() =>
      json({ errorMessages: [], errors: { issuetype: 'Specify a valid issue type' } }, 400),
    );
    const jira = createJiraClient({ ...site, fetch });

    const attempt = jira.createIssue({
      projectKey: 'SHOP',
      issueType: 'Bugg',
      summary: 'x',
      description: adfFromText('x'),
      labels: [],
    });

    await expect(attempt).rejects.toThrow(JiraError);
    await expect(attempt).rejects.toThrow(
      'Jira POST /rest/api/3/issue failed with status 400: issuetype: Specify a valid issue type',
    );
  });
});

describe('addComment', () => {
  it('posts the comment in Atlassian Document Format', async () => {
    const { calls, fetch } = fakeFetch(() => json({ id: '100' }, 201));
    const jira = createJiraClient({ ...site, fetch });

    await jira.addComment('SHOP-12', adfFromText('Still happening'));

    expect(calls).toEqual([
      expect.objectContaining({
        method: 'POST',
        url: 'https://example.atlassian.net/rest/api/3/issue/SHOP-12/comment',
        body: { body: adfFromText('Still happening') },
      }),
    ]);
  });
});

describe('reopenIssue', () => {
  const transitions = {
    transitions: [
      { id: '21', name: 'In Progress', to: { statusCategory: { key: 'indeterminate' } } },
      { id: '11', name: 'To Do', to: { statusCategory: { key: 'new' } } },
      { id: '31', name: 'Done', to: { statusCategory: { key: 'done' } } },
    ],
  };

  it('moves a done issue to a to-do status', async () => {
    const { calls, fetch } = fakeFetch((call) => {
      if (call.url.endsWith('?fields=status')) {
        return json({ key: 'SHOP-12', fields: { status: { statusCategory: { key: 'done' } } } });
      }
      if (call.method === 'GET') return json(transitions);
      return new Response(null, { status: 204 });
    });
    const jira = createJiraClient({ ...site, fetch });

    expect(await jira.reopenIssue('SHOP-12')).toBe(true);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET https://example.atlassian.net/rest/api/3/issue/SHOP-12?fields=status',
      'GET https://example.atlassian.net/rest/api/3/issue/SHOP-12/transitions',
      'POST https://example.atlassian.net/rest/api/3/issue/SHOP-12/transitions',
    ]);
    expect(calls[2]?.body).toEqual({ transition: { id: '11' } });
  });

  it('leaves an issue that is not done alone', async () => {
    const { calls, fetch } = fakeFetch(() =>
      json({ key: 'SHOP-12', fields: { status: { statusCategory: { key: 'indeterminate' } } } }),
    );
    const jira = createJiraClient({ ...site, fetch });

    expect(await jira.reopenIssue('SHOP-12')).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it('fails when the workflow has no way back from done', async () => {
    const { fetch } = fakeFetch((call) =>
      call.url.endsWith('?fields=status')
        ? json({ key: 'SHOP-12', fields: { status: { statusCategory: { key: 'done' } } } })
        : json({ transitions: [] }),
    );
    const jira = createJiraClient({ ...site, fetch });

    await expect(jira.reopenIssue('SHOP-12')).rejects.toThrow(
      'SHOP-12 is done and its workflow has no transition back to an open status',
    );
  });
});
