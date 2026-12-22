import { access, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type McpFile,
  mcpFile,
  type PeopleFile,
  peopleFile,
  type PeregrineFile,
  peregrineFile,
  type ProjectFile,
  projectFile,
  type RulesFile,
  rulesFile,
  skillFrontmatter,
  slug,
} from '@peregrine/schema';
import { parse as parseYaml } from 'yaml';
import type { z } from 'zod';
import { type ConfigIssue, formatPath } from './issues.js';
import { collectSecrets, findPlaintextCredentials, type SecretUse } from './secrets.js';
import { SourceFile } from './source-file.js';

export interface Skill {
  name: string;
  description: string;
  /** Path relative to the configuration root. */
  file: string;
}

export interface LoadedProject {
  id: string;
  project: ProjectFile;
  rules?: RulesFile;
  mcp?: McpFile;
  skills: Skill[];
  /** Contents of `context.md`, given to the AI when it analyses incidents. */
  context?: string;
}

export interface LoadedConfig {
  root: string;
  peregrine: PeregrineFile;
  people: PeopleFile;
  rules?: RulesFile;
  projects: LoadedProject[];
  secrets: SecretUse[];
}

export interface LoadResult {
  /** Present only when the configuration has no errors (warnings are allowed). */
  config?: LoadedConfig;
  issues: ConfigIssue[];
}

const PROJECT_FILES = new Set(['project.yaml', 'rules.yaml', 'mcp.json', 'context.md', 'skills']);

/** Reads a configuration repository, validates every file and checks references between them. */
export async function loadConfig(root: string): Promise<LoadResult> {
  const issues: ConfigIssue[] = [];
  const secrets: SecretUse[] = [];

  const readValidated = async <Schema extends z.ZodType>(
    relativePath: string,
    schema: Schema,
    options: { required: boolean },
  ): Promise<{ data: z.output<Schema>; source: SourceFile } | undefined> => {
    const absolutePath = join(root, relativePath);
    if (!(await exists(absolutePath))) {
      if (options.required)
        issues.push({ level: 'error', file: relativePath, message: 'file is missing' });
      return undefined;
    }
    const source = await SourceFile.read(absolutePath, relativePath);
    const result = source.validate(schema);
    secrets.push(...collectSecrets(relativePath, source.value()));
    issues.push(...result.issues);
    return result.data === undefined ? undefined : { data: result.data, source };
  };

  const peregrine = await readValidated('peregrine.yaml', peregrineFile, { required: true });
  const people = await readValidated('people.yaml', peopleFile, { required: true });
  const globalRules = await readValidated('rules.yaml', rulesFile, { required: false });

  if (people) checkPeople(people.data, people.source, issues);
  if (peregrine && people) {
    const known = new Set(people.data.people.map((p) => p.id));
    for (const [index, id] of (peregrine.data.reports?.recipients ?? []).entries()) {
      if (!known.has(id)) {
        issues.push(
          peregrine.source.issueAt(
            ['reports', 'recipients', index],
            `person "${id}" is not in people.yaml`,
          ),
        );
      }
    }
  }
  if (globalRules) checkRuleIds(globalRules.data.rules, globalRules.source, issues);
  if (globalRules && peregrine) {
    checkNotifyRoles(globalRules.data, globalRules.source, peregrine.data.roles, issues);
  }
  if (globalRules && globalRules.data.overrides.length > 0) {
    issues.push(
      globalRules.source.issueAt(['overrides'], 'overrides belong in project rules.yaml files'),
    );
  }

  const projects: LoadedProject[] = [];
  const hostnames = new Map<string, string>();

  for (const id of await listDirectories(join(root, 'projects'))) {
    const dir = `projects/${id}`;
    if (!slug.safeParse(id).success) {
      issues.push({
        level: 'error',
        file: dir,
        message: 'project directory name must use lowercase letters, digits and single hyphens',
      });
      continue;
    }

    for (const entry of await readdir(join(root, dir))) {
      if (!PROJECT_FILES.has(entry) && !entry.startsWith('.')) {
        issues.push({
          level: 'warning',
          file: `${dir}/${entry}`,
          message: 'unknown file is ignored',
        });
      }
    }

    const project = await readValidated(`${dir}/project.yaml`, projectFile, { required: true });
    const rules = await readValidated(`${dir}/rules.yaml`, rulesFile, { required: false });
    const mcp = await readValidated(`${dir}/mcp.json`, mcpFile, { required: false });
    if (mcp) issues.push(...findPlaintextCredentials(mcp.source, mcp.source.value()));
    const skills = await loadSkills(root, `${dir}/skills`, issues);
    const contextPath = join(root, dir, 'context.md');
    const context = (await exists(contextPath)) ? await readFile(contextPath, 'utf8') : undefined;

    if (!project) continue;

    if (peregrine && people) {
      checkProject(project.data, project.source, peregrine.data, people.data, issues);
    }
    for (const [index, server] of project.data.servers.entries()) {
      const other = hostnames.get(server.hostname);
      if (other) {
        issues.push(
          project.source.issueAt(
            ['servers', index, 'hostname'],
            `hostname is also used by project "${other}"`,
            'warning',
          ),
        );
      } else {
        hostnames.set(server.hostname, id);
      }
    }
    checkProjectAi(project.data, project.source, mcp?.data, issues);
    if (rules) checkProjectRules(rules.data, rules.source, globalRules?.data, issues);
    if (rules && peregrine)
      checkNotifyRoles(rules.data, rules.source, peregrine.data.roles, issues);

    projects.push({
      id,
      project: project.data,
      skills,
      ...(rules ? { rules: rules.data } : {}),
      ...(mcp ? { mcp: mcp.data } : {}),
      ...(context !== undefined ? { context } : {}),
    });
  }

  if (projects.length === 0 && !issues.some((i) => i.file.startsWith('projects/'))) {
    issues.push({ level: 'warning', file: 'projects', message: 'no projects are configured' });
  }

  const hasErrors = issues.some((issue) => issue.level === 'error');
  if (hasErrors || !peregrine || !people) return { issues };

  return {
    issues,
    config: {
      root,
      peregrine: peregrine.data,
      people: people.data,
      ...(globalRules ? { rules: globalRules.data } : {}),
      projects,
      secrets,
    },
  };
}

/**
 * Tool policies must name servers from `mcp.json`, and the analysis reaches only MCP
 * servers over HTTP, so other servers are pointed out instead of silently left out.
 */
function checkProjectAi(
  project: ProjectFile,
  source: SourceFile,
  mcp: McpFile | undefined,
  issues: ConfigIssue[],
): void {
  if (!project.ai.enabled) return;
  const servers = mcp?.mcpServers ?? {};
  for (const name of Object.keys(project.ai.tools)) {
    if (!(name in servers)) {
      issues.push(source.issueAt(['ai', 'tools', name], `mcp.json has no server "${name}"`));
    }
  }
  for (const [name, server] of Object.entries(servers)) {
    if (server.type !== 'http') {
      issues.push(
        source.issueAt(
          ['ai'],
          `MCP server "${name}" is not reached over HTTP, so the AI analysis does not use it`,
          'warning',
        ),
      );
    }
  }
}

/**
 * Reports secrets referenced by the configuration that are not available at runtime.
 * Each missing secret is reported once, at its first use.
 */
export function checkSecrets(config: LoadedConfig, available: ReadonlySet<string>): ConfigIssue[] {
  const reported = new Set<string>();
  const issues: ConfigIssue[] = [];
  for (const use of config.secrets) {
    if (available.has(use.name) || reported.has(use.name)) continue;
    reported.add(use.name);
    issues.push({
      level: 'error',
      file: use.file,
      path: formatPath(use.path),
      message: `secret ${use.name} is not set`,
    });
  }
  return issues;
}

function checkPeople(people: PeopleFile, source: SourceFile, issues: ConfigIssue[]) {
  const ids = new Set<string>();
  const emails = new Set<string>();
  for (const [index, person] of people.people.entries()) {
    if (ids.has(person.id)) {
      issues.push(
        source.issueAt(['people', index, 'id'], `person id "${person.id}" is duplicated`),
      );
    }
    const email = person.email.toLowerCase();
    if (emails.has(email)) {
      issues.push(
        source.issueAt(['people', index, 'email'], `email ${person.email} is duplicated`),
      );
    }
    ids.add(person.id);
    emails.add(email);
  }
}

function checkProject(
  project: ProjectFile,
  source: SourceFile,
  peregrine: PeregrineFile,
  people: PeopleFile,
  issues: ConfigIssue[],
) {
  const roles = new Set(peregrine.roles);
  const byId = new Map(people.people.map((person) => [person.id, person]));

  for (const [role, owners] of Object.entries(project.owners)) {
    if (!roles.has(role)) {
      issues.push(
        source.issueAt(
          ['owners', role],
          `role "${role}" is not defined in peregrine.yaml (roles: ${peregrine.roles.join(', ')})`,
        ),
      );
    }
    for (const [index, personId] of owners.entries()) {
      const person = byId.get(personId);
      if (!person) {
        issues.push(
          source.issueAt(['owners', role, index], `person "${personId}" is not in people.yaml`),
        );
      } else {
        if (project.notifications.slack && !person.slack) {
          issues.push(
            source.issueAt(
              ['owners', role, index],
              `"${personId}" has no slack.userId in people.yaml, so Slack messages cannot @mention them`,
              'warning',
            ),
          );
        }
        if (project.notifications.discord && !person.discord) {
          issues.push(
            source.issueAt(
              ['owners', role, index],
              `"${personId}" has no discord.userId in people.yaml, so Discord messages cannot @mention them`,
              'warning',
            ),
          );
        }
      }
    }
  }

  for (const [index, personId] of project.viewers.entries()) {
    if (!byId.has(personId)) {
      issues.push(source.issueAt(['viewers', index], `person "${personId}" is not in people.yaml`));
    }
  }

  const serverIds = new Set<string>();
  for (const [index, server] of project.servers.entries()) {
    if (serverIds.has(server.id)) {
      issues.push(
        source.issueAt(['servers', index, 'id'], `server id "${server.id}" is duplicated`),
      );
    }
    serverIds.add(server.id);
  }

  if (project.jira && !peregrine.integrations.jira) {
    issues.push(
      source.issueAt(['jira'], 'Jira is not configured in peregrine.yaml (integrations.jira)'),
    );
  }
  if (project.notifications.email && !peregrine.channels.email) {
    issues.push(
      source.issueAt(
        ['notifications', 'email'],
        'email is not configured in peregrine.yaml (channels.email)',
      ),
    );
  }
}

/** Roles a rule notifies must be roles of the organization. */
function checkNotifyRoles(
  rules: RulesFile,
  source: SourceFile,
  roles: readonly string[],
  issues: ConfigIssue[],
) {
  const entries = [
    ...rules.rules.map((rule, index) => ({ path: ['rules', index], notify: rule.notify })),
    ...rules.overrides.map((o, index) => ({ path: ['overrides', index], notify: o.notify })),
  ];
  for (const { path, notify } of entries) {
    for (const [index, role] of (notify ?? []).entries()) {
      if (roles.includes(role)) continue;
      issues.push(
        source.issueAt(
          [...path, 'notify', index],
          `role "${role}" is not defined in peregrine.yaml (roles: ${roles.join(', ')})`,
        ),
      );
    }
  }
}

function checkRuleIds(rules: RulesFile['rules'], source: SourceFile, issues: ConfigIssue[]) {
  const ids = new Set<string>();
  for (const [index, rule] of rules.entries()) {
    if (ids.has(rule.id)) {
      issues.push(source.issueAt(['rules', index, 'id'], `rule id "${rule.id}" is duplicated`));
    }
    ids.add(rule.id);
  }
}

/** Fields an override may change, by the type of the rule it overrides. */
const OVERRIDABLE: Record<string, ReadonlySet<string>> = {
  threshold: new Set(['value', 'for']),
  heartbeat: new Set(['missingFor']),
  process: new Set(['for']),
  vulnerability: new Set(['minSeverity']),
  cost: new Set(['increasePercent']),
};

function checkProjectRules(
  rules: RulesFile,
  source: SourceFile,
  globalRules: RulesFile | undefined,
  issues: ConfigIssue[],
) {
  checkRuleIds(rules.rules, source, issues);
  const inherited = new Map((globalRules?.rules ?? []).map((rule) => [rule.id, rule]));

  for (const [index, rule] of rules.rules.entries()) {
    if (inherited.has(rule.id)) {
      issues.push(
        source.issueAt(
          ['rules', index, 'id'],
          `rule "${rule.id}" is already defined in rules.yaml at the root; change it under "overrides" instead`,
        ),
      );
    }
  }

  for (const [index, override] of rules.overrides.entries()) {
    const base = inherited.get(override.id);
    if (!base) {
      issues.push(
        source.issueAt(
          ['overrides', index, 'id'],
          `there is no rule "${override.id}" in rules.yaml at the root to override`,
        ),
      );
      continue;
    }
    const allowed = OVERRIDABLE[base.type] ?? new Set<string>();
    for (const field of Object.keys(override)) {
      if (['id', 'severity', 'enabled', 'notify'].includes(field) || allowed.has(field)) continue;
      issues.push(
        source.issueAt(
          ['overrides', index, field],
          `"${field}" does not apply to ${base.type} rule "${base.id}"`,
        ),
      );
    }
  }
}

async function loadSkills(root: string, dir: string, issues: ConfigIssue[]): Promise<Skill[]> {
  const skills: Skill[] = [];
  for (const name of await listDirectories(join(root, dir))) {
    const file = `${dir}/${name}/SKILL.md`;
    const absolutePath = join(root, file);
    if (!(await exists(absolutePath))) {
      issues.push({ level: 'error', file, message: 'skill directory has no SKILL.md' });
      continue;
    }
    const text = await readFile(absolutePath, 'utf8');
    const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
    if (!match?.[1]) {
      issues.push({
        level: 'error',
        file,
        line: 1,
        message: 'SKILL.md must start with YAML frontmatter containing name and description',
      });
      continue;
    }
    const result = skillFrontmatter.safeParse(safeParseYaml(match[1]));
    if (!result.success) {
      for (const issue of result.error.issues) {
        issues.push({
          level: 'error',
          file,
          path: formatPath(issue.path.filter((k): k is string | number => typeof k !== 'symbol')),
          message: issue.message,
        });
      }
      continue;
    }
    if (result.data.name !== name) {
      issues.push({
        level: 'warning',
        file,
        path: 'name',
        message: `skill name "${result.data.name}" differs from its directory "${name}"`,
      });
    }
    skills.push({ name: result.data.name, description: result.data.description, file });
  }
  return skills;
}

function safeParseYaml(text: string): unknown {
  try {
    return parseYaml(text);
  } catch {
    return undefined;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function listDirectories(path: string): Promise<string[]> {
  if (!(await exists(path))) return [];
  const entries = await readdir(path, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort();
}
