import { describe, expect, it } from 'vitest';
import type { AiTool } from './provider.js';
import { guardTools, type ToolCallRecord } from './tools.js';

const SECRET = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';

function tool(run: AiTool['run']): AiTool {
  return {
    name: 'repo__read_file',
    description: 'Read a file.',
    inputSchema: { type: 'object' },
    run,
  };
}

function guarded(run: AiTool['run'], options: { maxCalls?: number; maxResultChars?: number } = {}) {
  const records: ToolCallRecord[] = [];
  const [wrapped] = guardTools([tool(run)], {
    mask: { secrets: { REPO_TOKEN: SECRET } },
    maxCalls: options.maxCalls ?? 5,
    ...(options.maxResultChars ? { maxResultChars: options.maxResultChars } : {}),
    onCall: (record) => {
      records.push(record);
    },
  });
  if (!wrapped) throw new Error('no tool');
  return { wrapped, records };
}

describe('guarded tools', () => {
  it('masks what a tool returns and writes the call to the audit log', async () => {
    const { wrapped, records } = guarded(() =>
      Promise.resolve(`token=${SECRET}\nowner: jan@example.com`),
    );

    const output = await wrapped.run({ path: 'people/jan@example.com/notes.md' });

    expect(output).not.toContain(SECRET);
    expect(output).not.toContain('jan@example.com');
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      tool: 'repo__read_file',
      input: { path: 'people/[email]/notes.md' },
      ok: true,
      output,
    });
  });

  it('records inputs with credentials that are not strings', async () => {
    const { wrapped, records } = guarded(() => Promise.resolve('ok'));

    await expect(wrapped.run({ token: 12345, page: 2 })).resolves.toBe('ok');
    expect(records[0]).toMatchObject({ ok: true, input: { token: '[masked]', page: 2 } });
  });

  it('cuts a long result', async () => {
    const { wrapped } = guarded(() => Promise.resolve('x'.repeat(50)), { maxResultChars: 10 });

    expect(await wrapped.run({})).toBe('xxxxxxxxxx\n[cut: 40 more characters]');
  });

  it('masks errors and records them as failed calls', async () => {
    const { wrapped, records } = guarded(() =>
      Promise.reject(new Error(`401 for token ${SECRET}`)),
    );

    await expect(wrapped.run({})).rejects.toThrow('401 for token [secret:REPO_TOKEN]');
    expect(records[0]).toMatchObject({ ok: false, output: '401 for token [secret:REPO_TOKEN]' });
  });

  it('refuses calls past the limit without running the tool', async () => {
    let runs = 0;
    const { wrapped, records } = guarded(
      () => {
        runs++;
        return Promise.resolve('ok');
      },
      { maxCalls: 2 },
    );

    await wrapped.run({});
    await wrapped.run({});
    await expect(wrapped.run({})).rejects.toThrow('Tool call limit of 2 reached');
    expect(runs).toBe(2);
    expect(records.map((r) => r.ok)).toEqual([true, true, false]);
  });
});
