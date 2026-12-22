import { cp, mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { durationSeconds } from '@peregrine/schema';
import {
  checkSecrets,
  effectiveRules,
  loadConfig,
  silenceThresholdSeconds,
  type ConfigIssue,
} from './index.js';

const EXAMPLE = new URL('../../../examples/config', import.meta.url).pathname;

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'peregrine-config-'));
  await cp(EXAMPLE, root, { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function edit(file: string, change: (text: string) => string) {
  const path = join(root, file);
  await writeFile(path, change(await readFile(path, 'utf8')));
}

function errors(issues: ConfigIssue[]) {
  return issues.filter((issue) => issue.level === 'error');
}

describe('loadConfig', () => {
  it('loads the example configuration without errors or warnings', async () => {
    const { config, issues } = await loadConfig(root);

    expect(issues).toEqual([]);
    expect(config?.projects.map((p) => p.id)).toEqual([
      'company-blog',
      'corporate-site',
      'shop-frontend',
    ]);
    expect(config?.people.people).toHaveLength(3);
    const shop = config?.projects.find((p) => p.id === 'shop-frontend');
    expect(shop?.skills.map((s) => s.name)).toEqual(['debug-nextjs-errors']);
    expect(Object.keys(shop?.mcp?.mcpServers ?? {})).toEqual(['github', 'sentry']);
    expect(shop?.context).toContain('checkout-worker');
  });

  it('collects every referenced secret, including ones inside longer strings', async () => {
    const { config } = await loadConfig(root);
    const names = new Set(config?.secrets.map((s) => s.name));

    expect(names).toEqual(
      new Set([
        'SMTP_PASSWORD',
        'JIRA_API_TOKEN',
        'JIRA_WEBHOOK_SECRET',
        'DISCORD_WEBHOOK_SHOP',
        'SLACK_WEBHOOK_SHOP',
        'DISCORD_WEBHOOK_CORPORATE',
        'DISCORD_WEBHOOK_REPORTS',
        'GITHUB_MCP_TOKEN',
        'ANTHROPIC_API_KEY',
      ]),
    );
  });

  it('points at the line of an owner who is not in people.yaml', async () => {
    await edit('projects/shop-frontend/project.yaml', (t) =>
      t.replace('frontend: [anna]', 'frontend: [anna, marek]'),
    );

    const { config, issues } = await loadConfig(root);

    expect(config).toBeUndefined();
    expect(errors(issues)).toEqual([
      {
        level: 'error',
        file: 'projects/shop-frontend/project.yaml',
        line: 17,
        column: 20,
        path: 'owners.frontend[1]',
        message: 'person "marek" is not in people.yaml',
      },
    ]);
  });

  it('rejects a viewer who is not in people.yaml', async () => {
    await edit('projects/corporate-site/project.yaml', (t) =>
      t.replace('viewers: [anna]', 'viewers: [anna, marek]'),
    );

    const { issues } = await loadConfig(root);

    expect(errors(issues)).toMatchObject([
      { path: 'viewers[1]', message: 'person "marek" is not in people.yaml' },
    ]);
  });

  it('rejects a role that peregrine.yaml does not define', async () => {
    await edit('projects/corporate-site/project.yaml', (t) =>
      t.replace('backend: [ola]', 'qa: [ola]'),
    );

    const { issues } = await loadConfig(root);

    expect(errors(issues)[0]?.message).toBe(
      'role "qa" is not defined in peregrine.yaml (roles: frontend, backend, devops)',
    );
  });

  it('rejects a rule that notifies a role peregrine.yaml does not define', async () => {
    await edit('projects/shop-frontend/rules.yaml', (t) =>
      t.replace(
        '  - id: high-cpu\n    value: 75',
        '  - id: high-cpu\n    value: 75\n    notify: [ops]',
      ),
    );

    const { issues } = await loadConfig(root);

    expect(errors(issues)).toMatchObject([
      {
        file: 'projects/shop-frontend/rules.yaml',
        message: 'role "ops" is not defined in peregrine.yaml (roles: frontend, backend, devops)',
      },
    ]);
  });

  it('rejects a credential written as plain text in mcp.json', async () => {
    await edit('projects/shop-frontend/mcp.json', (t) =>
      t.replace('Bearer ${secret:GITHUB_MCP_TOKEN}', 'Bearer ghp_abc123'),
    );

    const { issues } = await loadConfig(root);

    expect(errors(issues)).toMatchObject([
      {
        file: 'projects/shop-frontend/mcp.json',
        line: 7,
        path: 'mcpServers.github.headers.Authorization',
      },
    ]);
  });

  it('rejects an override field that does not apply to the rule type', async () => {
    await edit('projects/shop-frontend/rules.yaml', (t) =>
      t.replace('  - id: known-vulnerability\n', '  - id: known-vulnerability\n    value: 3\n'),
    );

    const { issues } = await loadConfig(root);

    expect(errors(issues)[0]?.message).toBe(
      '"value" does not apply to vulnerability rule "known-vulnerability"',
    );
  });

  it('asks to use overrides when a project redefines a default rule', async () => {
    await edit('projects/shop-frontend/rules.yaml', (t) =>
      t.replace('id: checkout-queue-stopped', 'id: agent-silent'),
    );

    const { issues } = await loadConfig(root);

    expect(errors(issues)[0]?.message).toContain('change it under "overrides" instead');
  });

  it('reports YAML syntax errors with their line', async () => {
    await edit('people.yaml', (t) => t.replace('  - id: tomasz', '  - id: [tomasz'));

    const { issues } = await loadConfig(root);

    expect(errors(issues)[0]).toMatchObject({ file: 'people.yaml', line: 15 });
  });

  it('rejects an unsupported format version', async () => {
    await edit('peregrine.yaml', (t) => t.replace('version: 1', 'version: 2'));

    const { issues } = await loadConfig(root);

    expect(errors(issues)[0]).toMatchObject({
      file: 'peregrine.yaml',
      path: 'version',
      message: 'only format version 1 is supported',
    });
  });

  it('requires SKILL.md frontmatter', async () => {
    await mkdir(join(root, 'projects/shop-frontend/skills/broken'));
    await writeFile(
      join(root, 'projects/shop-frontend/skills/broken/SKILL.md'),
      '# No frontmatter',
    );

    const { issues } = await loadConfig(root);

    expect(errors(issues)[0]).toMatchObject({
      file: 'projects/shop-frontend/skills/broken/SKILL.md',
    });
  });

  it('warns when a Discord owner has no user ID for @mentions', async () => {
    await edit('people.yaml', (t) =>
      t.replace("    discord:\n      userId: '80351110224678914'\n", ''),
    );

    const { config, issues } = await loadConfig(root);

    expect(config).toBeDefined();
    expect(issues).toMatchObject([{ level: 'warning', path: 'owners.backend[0]' }]);
  });

  it('warns when a Slack owner has no member ID for @mentions', async () => {
    await edit('people.yaml', (t) => t.replace('    slack:\n      userId: U04TOMASZ01\n', ''));

    const { config, issues } = await loadConfig(root);

    expect(config).toBeDefined();
    expect(issues).toMatchObject([
      {
        level: 'warning',
        file: 'projects/shop-frontend/project.yaml',
        path: 'owners.devops[0]',
        message:
          '"tomasz" has no slack.userId in people.yaml, so Slack messages cannot @mention them',
      },
    ]);
  });

  it('rejects a Slack member ID in the wrong form', async () => {
    await edit('people.yaml', (t) => t.replace('U04ANNA0001', 'anna'));

    const { config, issues } = await loadConfig(root);

    expect(config).toBeUndefined();
    expect(issues).toMatchObject([
      { level: 'error', message: expect.stringContaining('use the Slack member ID') as unknown },
    ]);
  });
});

describe('monthly report', () => {
  it('rejects a recipient who is not in people.yaml', async () => {
    await edit('peregrine.yaml', (t) => t.replace('    - tomasz', '    - nobody'));

    const { config, issues } = await loadConfig(root);

    expect(config).toBeUndefined();
    expect(issues).toMatchObject([
      { path: 'reports.recipients[1]', message: 'person "nobody" is not in people.yaml' },
    ]);
  });
});

describe('AI settings of a project', () => {
  it('rejects tool rules for a server that mcp.json does not have', async () => {
    await edit('projects/shop-frontend/project.yaml', (t) => t.replace('    sentry:', '    jira:'));

    const { config, issues } = await loadConfig(root);

    expect(config).toBeUndefined();
    expect(issues).toMatchObject([
      { level: 'error', path: 'ai.tools.jira', message: 'mcp.json has no server "jira"' },
    ]);
  });

  it('warns about an MCP server the analysis cannot reach', async () => {
    await edit('projects/shop-frontend/mcp.json', (t) =>
      t.replace(
        '"mcpServers": {',
        '"mcpServers": {\n    "files": { "command": "npx", "args": ["files-mcp"] },',
      ),
    );

    const { config, issues } = await loadConfig(root);

    expect(config).toBeDefined();
    expect(issues).toMatchObject([
      {
        level: 'warning',
        message: 'MCP server "files" is not reached over HTTP, so the AI analysis does not use it',
      },
    ]);
  });

  it('checks nothing when the analysis is off for the project', async () => {
    await edit('projects/shop-frontend/project.yaml', (t) =>
      t.replace('ai:\n', 'ai:\n  enabled: false\n').replace('    sentry:', '    jira:'),
    );

    const { issues } = await loadConfig(root);

    expect(issues).toEqual([]);
  });
});

describe('checkSecrets', () => {
  it('reports each missing secret once', async () => {
    const { config } = await loadConfig(root);
    if (!config) throw new Error('example config should load');

    const issues = checkSecrets(
      config,
      new Set([
        'SMTP_PASSWORD',
        'JIRA_API_TOKEN',
        'JIRA_WEBHOOK_SECRET',
        'GITHUB_MCP_TOKEN',
        'ANTHROPIC_API_KEY',
      ]),
    );

    expect(issues.map((i) => i.message)).toEqual([
      'secret DISCORD_WEBHOOK_REPORTS is not set',
      'secret DISCORD_WEBHOOK_CORPORATE is not set',
      'secret DISCORD_WEBHOOK_SHOP is not set',
      'secret SLACK_WEBHOOK_SHOP is not set',
    ]);
  });
});

describe('effectiveRules', () => {
  it('applies project overrides on top of the defaults and adds project rules', async () => {
    const { config } = await loadConfig(root);
    if (!config) throw new Error('example config should load');

    const rules = effectiveRules(config, 'shop-frontend');

    expect(rules.map((r) => r.id)).toEqual([
      'agent-silent',
      'high-cpu',
      'memory-high',
      'disk-almost-full',
      'replication-queue-stuck',
      'errors-spike',
      'known-vulnerability',
      'checkout-queue-stopped',
    ]);
    expect(rules.find((r) => r.id === 'high-cpu')).toMatchObject({ value: 75, for: '10m' });
    expect(rules.find((r) => r.id === 'known-vulnerability')?.severity).toBe('critical');
  });

  it('leaves out rules switched off for a project', async () => {
    await edit('projects/shop-frontend/rules.yaml', (t) =>
      t.replace('  - id: high-cpu\n    value: 75', '  - id: high-cpu\n    enabled: false'),
    );
    const { config } = await loadConfig(root);
    if (!config) throw new Error('config should load');

    expect(effectiveRules(config, 'shop-frontend').map((r) => r.id)).not.toContain('high-cpu');
    expect(effectiveRules(config, 'corporate-site').map((r) => r.id)).toContain('high-cpu');
  });
});

describe('silenceThresholdSeconds', () => {
  it('follows the shortest heartbeat rule of the project', async () => {
    await edit('projects/shop-frontend/rules.yaml', (t) =>
      t.replace('overrides:\n', 'overrides:\n  - id: agent-silent\n    missingFor: 5m\n'),
    );
    const { config } = await loadConfig(root);
    if (!config) throw new Error('config should load');

    expect(silenceThresholdSeconds(config, 'shop-frontend')).toBe(300);
    expect(silenceThresholdSeconds(config, 'corporate-site')).toBe(900);
  });

  it('falls back to 15 minutes when no heartbeat rule applies', async () => {
    await writeFile(
      join(root, 'projects/corporate-site/rules.yaml'),
      'version: 1\noverrides:\n  - id: agent-silent\n    enabled: false\n',
    );
    const { config } = await loadConfig(root);
    if (!config) throw new Error('config should load');

    expect(silenceThresholdSeconds(config, 'corporate-site')).toBe(900);
  });
});

describe('durationSeconds', () => {
  it('reads seconds, minutes, hours and days', () => {
    expect(['30s', '5m', '2h', '7d'].map(durationSeconds)).toEqual([30, 300, 7200, 604_800]);
  });
});
