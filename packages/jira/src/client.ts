import { z } from 'zod';
import type { AdfDocument } from './adf.js';

/*
 * Client for the Jira Cloud platform REST API v3
 * (https://developer.atlassian.com/cloud/jira/platform/rest/v3/), authenticated with an
 * account's email and API token.
 */

export interface NewIssue {
  projectKey: string;
  issueType: string;
  summary: string;
  description: AdfDocument;
  labels: string[];
  assigneeAccountId?: string;
}

export interface JiraClient {
  createIssue(issue: NewIssue): Promise<{ key: string }>;
  addComment(issueKey: string, body: AdfDocument): Promise<void>;
  /**
   * Moves a done issue back to a to-do (or else in-progress) status. Returns false when
   * the issue was not done, so there was nothing to do.
   */
  reopenIssue(issueKey: string): Promise<boolean>;
}

export interface JiraClientOptions {
  /** Site URL, e.g. https://your-company.atlassian.net */
  url: string;
  user: string;
  apiToken: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export class JiraError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'JiraError';
  }
}

const createdIssue = z.object({ key: z.string() });
const statusCategory = z.object({ key: z.string() });
const issueStatus = z.object({
  fields: z.object({ status: z.object({ statusCategory }) }),
});
const transitionList = z.object({
  transitions: z.array(z.object({ id: z.string(), to: z.object({ statusCategory }).optional() })),
});
const errorBody = z.object({
  errorMessages: z.array(z.string()).default([]),
  errors: z.record(z.string(), z.string()).default({}),
});

export function createJiraClient(options: JiraClientOptions): JiraClient {
  const base = options.url.endsWith('/') ? options.url : `${options.url}/`;
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const authorization = `Basic ${Buffer.from(`${options.user}:${options.apiToken}`).toString('base64')}`;

  async function request(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
    const response = await doFetch(new URL(path, base).toString(), {
      method,
      headers: {
        authorization,
        accept: 'application/json',
        'user-agent': 'peregrine',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new JiraError(
        `Jira ${method} /${path.split('?')[0] ?? path} failed with status ${response.status}${explain(text)}`,
        response.status,
      );
    }
    return text === '' ? undefined : (JSON.parse(text) as unknown);
  }

  const issuePath = (key: string) => `rest/api/3/issue/${encodeURIComponent(key)}`;

  return {
    async createIssue(issue) {
      const raw = await request('POST', 'rest/api/3/issue', {
        fields: {
          project: { key: issue.projectKey },
          issuetype: { name: issue.issueType },
          summary: issue.summary,
          description: issue.description,
          labels: issue.labels,
          ...(issue.assigneeAccountId ? { assignee: { accountId: issue.assigneeAccountId } } : {}),
        },
      });
      return { key: createdIssue.parse(raw).key };
    },

    async addComment(issueKey, body) {
      await request('POST', `${issuePath(issueKey)}/comment`, { body });
    },

    async reopenIssue(issueKey) {
      const issue = issueStatus.parse(await request('GET', `${issuePath(issueKey)}?fields=status`));
      if (issue.fields.status.statusCategory.key !== 'done') return false;

      const { transitions } = transitionList.parse(
        await request('GET', `${issuePath(issueKey)}/transitions`),
      );
      const target =
        transitions.find((t) => t.to?.statusCategory.key === 'new') ??
        transitions.find((t) => t.to?.statusCategory.key === 'indeterminate');
      if (!target) {
        throw new JiraError(
          `${issueKey} is done and its workflow has no transition back to an open status`,
        );
      }
      await request('POST', `${issuePath(issueKey)}/transitions`, {
        transition: { id: target.id },
      });
      return true;
    },
  };
}

/** Jira's own words about a failed request, when it sent any. */
function explain(text: string): string {
  try {
    const parsed = errorBody.safeParse(JSON.parse(text));
    if (!parsed.success) return '';
    const parts = [
      ...parsed.data.errorMessages,
      ...Object.entries(parsed.data.errors).map(([field, message]) => `${field}: ${message}`),
    ];
    return parts.length > 0 ? `: ${parts.join('; ')}` : '';
  } catch {
    return '';
  }
}
