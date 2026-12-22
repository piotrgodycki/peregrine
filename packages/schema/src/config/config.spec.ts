import { describe, expect, it } from 'vitest';
import { mcpFile, peregrineFile, projectFile, rulesFile, secretName, secretRef } from '../index.js';

describe('secret references', () => {
  it('accept only the ${secret:NAME} form', () => {
    expect(secretRef.safeParse('${secret:DISCORD_WEBHOOK}').success).toBe(true);
    expect(secretRef.safeParse('https://discord.com/api/webhooks/1/abc').success).toBe(false);
    expect(secretRef.safeParse('${secret:lowercase}').success).toBe(false);
  });

  it('expose the secret name', () => {
    expect(secretName('${secret:JIRA_API_TOKEN}')).toBe('JIRA_API_TOKEN');
    expect(secretName('plain text')).toBeUndefined();
  });
});

describe('project.yaml', () => {
  const minimal = {
    version: 1,
    name: 'Shop',
    stack: ['node'],
    servers: [{ id: 'web-1', hostname: 'web-1.example.com' }],
    owners: { frontend: ['anna'] },
  };

  it('fills in defaults', () => {
    const project = projectFile.parse(minimal);
    expect(project.servers[0]?.environment).toBe('production');
    expect(project.hosted).toEqual([]);
  });

  it('requires something to monitor', () => {
    const result = projectFile.safeParse({ ...minimal, servers: [] });
    expect(result.error?.issues[0]?.message).toBe(
      'a project needs at least one server or hosted platform to monitor',
    );
  });

  it('accepts a hosted platform instead of servers', () => {
    const result = projectFile.safeParse({
      ...minimal,
      servers: [],
      hosted: [{ provider: 'vercel', id: 'shop', apiToken: '${secret:VERCEL_TOKEN}' }],
    });
    expect(result.success).toBe(true);
  });

  it('rejects unknown fields to catch typos', () => {
    expect(projectFile.safeParse({ ...minimal, onwers: {} }).success).toBe(false);
  });
});

describe('peregrine.yaml', () => {
  const minimal = { version: 1, organization: 'Example', roles: ['frontend'] };

  it('reopens incidents that come back within a day by default', () => {
    expect(peregrineFile.parse(minimal).incidents).toEqual({ reopenWithin: '24h' });
    expect(
      peregrineFile.safeParse({ ...minimal, incidents: { reopenWithin: 'a day' } }).success,
    ).toBe(false);
  });

  it('sends the monthly report by email, to Discord or both, but somewhere', () => {
    const discord = { webhook: '${secret:DISCORD_WEBHOOK_REPORTS}' };
    expect(peregrineFile.safeParse({ ...minimal, reports: { discord } }).success).toBe(true);
    expect(
      peregrineFile.safeParse({ ...minimal, reports: { recipients: ['anna'], discord } }).success,
    ).toBe(true);
    expect(peregrineFile.safeParse({ ...minimal, reports: {} }).error?.issues[0]?.message).toBe(
      'name recipients, a discord webhook or both',
    );
  });
});

describe('rules.yaml', () => {
  it('validates each rule type with its own fields', () => {
    const result = rulesFile.safeParse({
      version: 1,
      rules: [
        { id: 'cpu', type: 'threshold', metric: 'cpu_percent', operator: '>', severity: 'low' },
      ],
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['rules', 0, 'value']);
  });
});

describe('mcp.json', () => {
  it('accepts local and remote servers in the Claude Code format', () => {
    const result = mcpFile.safeParse({
      mcpServers: {
        filesystem: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem'] },
        sentry: { type: 'http', url: 'https://mcp.sentry.dev/mcp' },
      },
    });
    expect(result.success).toBe(true);
  });
});
