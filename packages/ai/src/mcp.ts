import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { AiTool } from './provider.js';

/** An MCP server from `mcp.json` that the central service can reach. */
export interface RemoteMcpServer {
  url: string;
  /** Headers with their secrets already resolved. */
  headers: Record<string, string>;
}

/**
 * Which tools of a server the analysis may use. Without a policy only tools the server
 * marks read-only (`readOnlyHint`) are allowed; `allow` adds tools by name (`*` for
 * every tool), `deny` takes them away and wins over both.
 */
export interface ToolPolicy {
  allow?: string[];
  deny?: string[];
}

export interface McpToolset {
  tools: AiTool[];
  /** Tools the policy left out, by server, for the audit trail. */
  skipped: { server: string; tool: string; reason: string }[];
  /** Servers that could not be reached, with the error. */
  failed: { server: string; error: string }[];
  close(): Promise<void>;
}

const MAX_NAME = 64;

export function toolAllowed(
  tool: { name: string; annotations?: { readOnlyHint?: boolean | undefined } | undefined },
  policy: ToolPolicy = {},
): { allowed: boolean; reason: string } {
  if (policy.deny?.includes(tool.name)) return { allowed: false, reason: 'denied in project.yaml' };
  if (policy.allow?.includes(tool.name) || policy.allow?.includes('*')) {
    return { allowed: true, reason: 'allowed in project.yaml' };
  }
  return tool.annotations?.readOnlyHint === true
    ? { allowed: true, reason: 'read-only' }
    : { allowed: false, reason: 'not marked read-only' };
}

/**
 * Connects to a project's MCP servers and offers the allowed tools as `<server>__<tool>`.
 * A server that cannot be reached is reported and left out; the analysis goes on.
 */
export async function connectMcpTools(
  servers: Record<string, RemoteMcpServer>,
  policies: Record<string, ToolPolicy> = {},
  { timeoutMs = 30_000, fetch: doFetch }: { timeoutMs?: number; fetch?: typeof fetch } = {},
): Promise<McpToolset> {
  const clients: Client[] = [];
  const tools: AiTool[] = [];
  const skipped: McpToolset['skipped'] = [];
  const failed: McpToolset['failed'] = [];

  for (const [server, config] of Object.entries(servers)) {
    const client = new Client({ name: 'peregrine', version: '0.0.0' });
    try {
      const transport = new StreamableHTTPClientTransport(new URL(config.url), {
        requestInit: { headers: config.headers },
        ...(doFetch ? { fetch: doFetch } : {}),
      });
      await client.connect(transport, { timeout: timeoutMs });
      clients.push(client);

      let cursor: string | undefined;
      do {
        const page = await client.listTools(cursor ? { cursor } : {}, { timeout: timeoutMs });
        for (const tool of page.tools) {
          const verdict = toolAllowed(tool, policies[server]);
          if (!verdict.allowed) {
            skipped.push({ server, tool: tool.name, reason: verdict.reason });
            continue;
          }
          const name = `${server}__${tool.name}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, MAX_NAME);
          tools.push({
            name,
            description: `[${server}] ${tool.description ?? tool.name}`,
            inputSchema: { ...tool.inputSchema, type: 'object' },
            async run(input) {
              const result = await client.callTool(
                { name: tool.name, arguments: input },
                undefined,
                { timeout: timeoutMs },
              );
              const text = toText(result.content);
              if (result.isError) throw new Error(text || `${tool.name} failed`);
              return text;
            },
          });
        }
        cursor = page.nextCursor;
      } while (cursor);
    } catch (error) {
      failed.push({ server, error: error instanceof Error ? error.message : String(error) });
      await client.close().catch(() => undefined);
    }
  }

  return {
    tools,
    skipped,
    failed,
    async close() {
      await Promise.all(clients.map((c) => c.close().catch(() => undefined)));
    },
  };
}

/** Text of an MCP tool result; other content is named rather than passed on. */
function toText(content: unknown): string {
  if (!Array.isArray(content)) return '';
  return content
    .map((block: { type?: string; text?: string; resource?: { uri?: string; text?: string } }) => {
      if (block.type === 'text') return block.text ?? '';
      if (block.type === 'resource')
        return block.resource?.text ?? `[resource ${block.resource?.uri ?? ''}]`;
      return `[${block.type ?? 'unknown'} content]`;
    })
    .join('\n');
}
