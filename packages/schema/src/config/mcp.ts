import { z } from 'zod';

const stdioServer = z.strictObject({
  type: z.literal('stdio').optional(),
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).default({}),
});

const remoteServer = z.strictObject({
  type: z.enum(['http', 'sse']),
  url: z.url({ protocol: /^https?$/ }),
  headers: z.record(z.string(), z.string()).default({}),
});

export const mcpServer = z.union([stdioServer, remoteServer]);

/**
 * `projects/<id>/mcp.json`: MCP servers used when analysing and fixing incidents of
 * the project. The format matches `.mcp.json` of Claude Code, so the same file can be
 * used by developers directly.
 */
export const mcpFile = z.strictObject({
  mcpServers: z.record(
    z.string().regex(/^[a-zA-Z0-9_-]+$/, 'use letters, digits, hyphens and underscores'),
    mcpServer,
  ),
});

export type McpServer = z.infer<typeof mcpServer>;
export type McpFile = z.infer<typeof mcpFile>;
