import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { formatIssue, loadConfig } from '@peregrine/config';

export interface DevSetupOptions {
  /** Configuration repository root. */
  config: string;
  /** Base URL of the central service. */
  url?: string;
  /** Where to write the file. */
  out: string;
  /** Also copy the project's skills to `.claude/skills` next to the file. */
  skills?: boolean;
}

export interface DevSetupOutcome {
  ok: boolean;
  output: string;
}

/** The environment variable that holds the person's token for Peregrine's MCP server. */
export const MCP_TOKEN_VARIABLE = 'PEREGRINE_MCP_TOKEN';

type McpEntry = Record<string, unknown>;

/** `${secret:NAME}` as Claude Code expands environment variables: `${NAME}`. */
function toEnvReferences(value: unknown, names: Set<string>): unknown {
  if (typeof value === 'string') {
    return value.replace(/\$\{secret:([A-Z][A-Z0-9_]*)\}/g, (_m, name: string) => {
      names.add(name);
      return `\${${name}}`;
    });
  }
  if (Array.isArray(value)) return value.map((v) => toEnvReferences(v, names));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, toEnvReferences(v, names)]),
    );
  }
  return value;
}

/**
 * Writes `.mcp.json` for Claude Code with Peregrine's MCP server and the project's own
 * MCP servers, so fixing an incident uses the same context and tools as its analysis.
 * Servers already in the file under other names are kept.
 */
export async function devSetupCommand(
  projectId: string,
  options: DevSetupOptions,
  env: Record<string, string | undefined> = process.env,
): Promise<DevSetupOutcome> {
  const baseUrl = options.url ?? env.PEREGRINE_URL;
  if (!baseUrl) {
    return { ok: false, output: '✗ Pass --url or set PEREGRINE_URL to the central service.' };
  }
  let endpoint: URL;
  try {
    endpoint = new URL('mcp', baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`);
  } catch {
    return { ok: false, output: `✗ ${baseUrl} is not a URL.` };
  }

  const root = resolve(options.config);
  const { config, issues } = await loadConfig(root);
  if (!config) {
    return {
      ok: false,
      output: [
        '✗ The configuration is invalid:',
        ...issues.filter((i) => i.level === 'error').map(formatIssue),
      ].join('\n'),
    };
  }
  const project = config.projects.find((p) => p.id === projectId);
  if (!project) {
    return {
      ok: false,
      output: `✗ There is no project "${projectId}". Projects: ${config.projects.map((p) => p.id).join(', ')}.`,
    };
  }

  const variables = new Set<string>([MCP_TOKEN_VARIABLE]);
  const servers: Record<string, McpEntry> = {
    peregrine: {
      type: 'http',
      url: endpoint.href,
      headers: { Authorization: `Bearer \${${MCP_TOKEN_VARIABLE}}` },
    },
  };
  for (const [name, server] of Object.entries(project.mcp?.mcpServers ?? {})) {
    servers[name] = toEnvReferences(server, variables) as McpEntry;
  }

  const out = resolve(options.out);
  const existing = await readExisting(out);
  if (existing === 'invalid') {
    return { ok: false, output: `✗ ${options.out} is not valid JSON; fix or remove it first.` };
  }
  const kept = Object.keys(existing).filter((name) => !(name in servers));
  await writeFile(out, `${JSON.stringify({ mcpServers: { ...existing, ...servers } }, null, 2)}\n`);

  const lines = [
    `✓ Wrote ${options.out} for ${project.project.name} (${projectId}):`,
    ...Object.keys(servers).map((name) => `  ${name}`),
  ];
  if (kept.length > 0) lines.push(`  Kept: ${kept.join(', ')}`);

  if (options.skills && project.skills.length > 0) {
    const target = join(dirname(out), '.claude', 'skills');
    for (const skill of project.skills) {
      const destination = join(target, skill.name);
      await mkdir(destination, { recursive: true });
      await cp(dirname(join(root, skill.file)), destination, { recursive: true });
    }
    lines.push(
      `✓ Copied ${project.skills.length} skill(s) to .claude/skills: ${project.skills.map((s) => s.name).join(', ')}`,
    );
  }

  lines.push(
    '',
    'Set these environment variables before starting Claude Code:',
    ...[...variables].map(
      (name) =>
        `  ${name}${name === MCP_TOKEN_VARIABLE ? '   (from `peregrine person token create <you>`)' : ''}`,
    ),
  );
  return { ok: true, output: lines.join('\n') };
}

async function readExisting(path: string): Promise<Record<string, McpEntry> | 'invalid'> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    return {};
  }
  try {
    const parsed = JSON.parse(text) as { mcpServers?: Record<string, McpEntry> };
    return parsed.mcpServers ?? {};
  } catch {
    return 'invalid';
  }
}
