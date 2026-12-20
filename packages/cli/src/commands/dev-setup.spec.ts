import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { devSetupCommand } from './dev-setup.js';

const EXAMPLE = new URL('../../../../examples/config', import.meta.url).pathname;

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'peregrine-dev-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const read = async (file: string) => JSON.parse(await readFile(join(dir, file), 'utf8')) as unknown;

describe('peregrine dev setup', () => {
  it("writes .mcp.json with Peregrine and the project's servers, secrets as variables", async () => {
    const out = join(dir, '.mcp.json');
    const { ok, output } = await devSetupCommand(
      'shop-frontend',
      { config: EXAMPLE, url: 'https://peregrine.example.com', out },
      {},
    );

    expect(ok).toBe(true);
    expect(await read('.mcp.json')).toEqual({
      mcpServers: {
        peregrine: {
          type: 'http',
          url: 'https://peregrine.example.com/mcp',
          headers: { Authorization: 'Bearer ${PEREGRINE_MCP_TOKEN}' },
        },
        github: {
          type: 'http',
          url: 'https://api.githubcopilot.com/mcp/',
          headers: { Authorization: 'Bearer ${GITHUB_MCP_TOKEN}' },
        },
        sentry: { type: 'http', url: 'https://mcp.sentry.dev/mcp', headers: {} },
      },
    });
    expect(output).toContain('Set these environment variables before starting Claude Code:');
    expect(output).toContain('  GITHUB_MCP_TOKEN');
    expect(output).toContain(
      '  PEREGRINE_MCP_TOKEN   (from `peregrine person token create <you>`)',
    );
  });

  it('keeps other servers in an existing file and can copy the skills', async () => {
    const out = join(dir, '.mcp.json');
    await writeFile(
      out,
      JSON.stringify({ mcpServers: { local: { command: 'my-mcp' }, peregrine: { url: 'old' } } }),
    );

    const { output } = await devSetupCommand(
      'shop-frontend',
      { config: EXAMPLE, url: 'http://localhost:3000/', out, skills: true },
      { PEREGRINE_URL: 'ignored' },
    );

    const written = (await read('.mcp.json')) as { mcpServers: Record<string, { url?: string }> };
    expect(Object.keys(written.mcpServers)).toEqual(['local', 'peregrine', 'github', 'sentry']);
    expect(written.mcpServers.peregrine?.url).toBe('http://localhost:3000/mcp');
    expect(output).toContain('  Kept: local');
    expect(output).toContain('✓ Copied 1 skill(s) to .claude/skills: debug-nextjs-errors');
    const skill = await readFile(join(dir, '.claude/skills/debug-nextjs-errors/SKILL.md'), 'utf8');
    expect(skill).toContain('name: debug-nextjs-errors');
  });

  it('explains what is missing', async () => {
    const out = join(dir, '.mcp.json');
    expect(await devSetupCommand('shop-frontend', { config: EXAMPLE, out }, {})).toEqual({
      ok: false,
      output: '✗ Pass --url or set PEREGRINE_URL to the central service.',
    });
    expect(
      (await devSetupCommand('nope', { config: EXAMPLE, out }, { PEREGRINE_URL: 'http://x' }))
        .output,
    ).toBe('✗ There is no project "nope". Projects: company-blog, corporate-site, shop-frontend.');
    await writeFile(out, '{ not json');
    expect(
      (
        await devSetupCommand(
          'shop-frontend',
          { config: EXAMPLE, out },
          { PEREGRINE_URL: 'http://x' },
        )
      ).output,
    ).toBe(`✗ ${out} is not valid JSON; fix or remove it first.`);
  });
});
