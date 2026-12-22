import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { validateCommand } from './validate.js';

const EXAMPLE = new URL('../../../../examples/config', import.meta.url).pathname;

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'peregrine-cli-'));
  await cp(EXAMPLE, root, { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('peregrine config validate', () => {
  it('summarises a valid configuration', async () => {
    const { ok, output } = await validateCommand(root, {});

    expect(ok).toBe(true);
    expect(output).toBe(
      '✓ Configuration is valid: 3 projects, 3 people, 2 skills, 9 secrets referenced',
    );
  });

  it('lists errors with file, line and column', async () => {
    const file = join(root, 'projects/corporate-site/project.yaml');
    await writeFile(
      file,
      (await readFile(file, 'utf8')).replace('devops: [tomasz]', 'devops: [nobody]'),
    );

    const { ok, output } = await validateCommand(root, {});

    expect(ok).toBe(false);
    expect(output).toBe(
      [
        'projects/corporate-site/project.yaml:19:12  error  person "nobody" is not in people.yaml (owners.devops[0])',
        '✗ 1 error, 0 warnings',
      ].join('\n'),
    );
  });

  it('checks secrets against the environment when asked', async () => {
    const { ok, output } = await validateCommand(
      root,
      { secretsFromEnv: true },
      { SMTP_PASSWORD: 'x', JIRA_API_TOKEN: 'x', JIRA_WEBHOOK_SECRET: 'x', GITHUB_MCP_TOKEN: '' },
    );

    expect(ok).toBe(false);
    expect(output).toContain('secret DISCORD_WEBHOOK_SHOP is not set');
    expect(output).toContain('secret GITHUB_MCP_TOKEN is not set');
  });

  it('fails on warnings in strict mode', async () => {
    const people = join(root, 'people.yaml');
    await writeFile(
      people,
      (await readFile(people, 'utf8')).replace(
        "    discord:\n      userId: '80351110224678914'\n",
        '',
      ),
    );

    expect((await validateCommand(root, {})).ok).toBe(true);
    expect((await validateCommand(root, { strict: true })).ok).toBe(false);
  });

  it('prints JSON for other tools', async () => {
    const { output } = await validateCommand(root, { json: true });

    expect(JSON.parse(output)).toMatchObject({
      ok: true,
      issues: [],
      summary: { projects: ['company-blog', 'corporate-site', 'shop-frontend'], people: 3 },
    });
  });
});
