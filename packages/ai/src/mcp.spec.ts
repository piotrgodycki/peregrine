import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { connectMcpTools, toolAllowed, type McpToolset } from './mcp.js';

/** A real MCP server, reached through a fetch that hands requests straight to it. */
async function repositoryServer() {
  const server = new McpServer({ name: 'repository', version: '1.0.0' });
  const writes: string[] = [];
  const authHeaders: (string | null)[] = [];
  server.registerTool(
    'read_file',
    {
      description: 'Read a file of the repository.',
      inputSchema: { path: z.string() },
      annotations: { readOnlyHint: true },
    },
    ({ path }) => ({ content: [{ type: 'text', text: `contents of ${path}` }] }),
  );
  server.registerTool(
    'search_code',
    {
      description: 'Search the code.',
      inputSchema: { query: z.string() },
      annotations: { readOnlyHint: true },
    },
    () => ({ content: [{ type: 'text', text: 'no match' }], isError: true }),
  );
  server.registerTool(
    'create_branch',
    { description: 'Create a branch.', inputSchema: { name: z.string() } },
    ({ name }) => {
      writes.push(name);
      return { content: [{ type: 'text', text: 'created' }] };
    },
  );
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: randomUUID,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  const fetch = (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    authHeaders.push(request.headers.get('authorization'));
    return transport.handleRequest(request);
  };
  return { fetch, writes, authHeaders };
}

describe('MCP tool policy', () => {
  it('allows only read-only tools unless the project says otherwise', () => {
    const write = { name: 'create_branch' };
    const read = { name: 'read_file', annotations: { readOnlyHint: true } };

    expect(toolAllowed(read).allowed).toBe(true);
    expect(toolAllowed(write)).toEqual({ allowed: false, reason: 'not marked read-only' });
    expect(toolAllowed(write, { allow: ['create_branch'] }).allowed).toBe(true);
    expect(toolAllowed(write, { allow: ['*'] }).allowed).toBe(true);
    expect(toolAllowed(read, { allow: ['*'], deny: ['read_file'] })).toEqual({
      allowed: false,
      reason: 'denied in project.yaml',
    });
  });
});

describe('MCP tools of a project', () => {
  let toolset: McpToolset | undefined;
  afterEach(async () => {
    await toolset?.close();
  });

  it('offers the read-only tools of a server and runs them', async () => {
    const repo = await repositoryServer();
    toolset = await connectMcpTools(
      { repo: { url: 'http://repo.test/mcp', headers: { authorization: 'Bearer abc' } } },
      {},
      { fetch: repo.fetch },
    );

    expect(toolset.failed).toEqual([]);
    expect(toolset.tools.map((t) => t.name)).toEqual(['repo__read_file', 'repo__search_code']);
    expect(toolset.skipped).toEqual([
      { server: 'repo', tool: 'create_branch', reason: 'not marked read-only' },
    ]);
    expect(toolset.tools[0]?.description).toBe('[repo] Read a file of the repository.');
    expect(toolset.tools[0]?.inputSchema).toMatchObject({
      type: 'object',
      properties: { path: { type: 'string' } },
    });
    await expect(toolset.tools[0]?.run({ path: 'src/checkout.ts' })).resolves.toBe(
      'contents of src/checkout.ts',
    );
    await expect(toolset.tools[1]?.run({ query: 'x' })).rejects.toThrow('no match');
    expect(repo.authHeaders.every((h) => h === 'Bearer abc')).toBe(true);
  });

  it('offers a tool that changes things only when the project allows it', async () => {
    const repo = await repositoryServer();
    toolset = await connectMcpTools(
      { repo: { url: 'http://repo.test/mcp', headers: {} } },
      { repo: { allow: ['create_branch'], deny: ['search_code'] } },
      { fetch: repo.fetch },
    );

    expect(toolset.tools.map((t) => t.name)).toEqual(['repo__read_file', 'repo__create_branch']);
    await toolset.tools[1]?.run({ name: 'fix/checkout' });
    expect(repo.writes).toEqual(['fix/checkout']);
  });

  it('goes on without a server it cannot reach', async () => {
    toolset = await connectMcpTools(
      { down: { url: 'http://down.test/mcp', headers: {} } },
      {},
      { fetch: () => Promise.reject(new Error('connect ECONNREFUSED')), timeoutMs: 1000 },
    );

    expect(toolset.tools).toEqual([]);
    expect(toolset.failed).toHaveLength(1);
    expect(toolset.failed[0]?.server).toBe('down');
  });
});
