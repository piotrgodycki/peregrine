import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { groupLogs, maskValue, type MaskOptions } from '@peregrine/ai';
import type { LoadedConfig } from '@peregrine/config';
import {
  acknowledgeIncident,
  type Executor,
  findComponents,
  getIncident,
  getJiraIssue,
  getLatestAnalysis,
  incidentTrend,
  IncidentError,
  type IncidentStatus,
  listFindings,
  listIncidents,
  listInventory,
  listProjectSummaries,
  listServers,
  logsAroundIncident,
  serverLoad,
} from '@peregrine/db';
import { z } from 'zod';

export interface McpContext {
  db: Executor;
  config: LoadedConfig;
  /** The person whose token opened the session. */
  person: { personId: string; name: string };
  mask: MaskOptions;
  /** The projects every tool is limited to: what the person sees, or fewer. */
  projectIds: string[];
  version: string;
}

const timeZone = z
  .string()
  .refine(isTimeZone, 'is not a time zone')
  .optional()
  .describe('IANA name, such as Europe/Warsaw; default: UTC');

const STATUSES = ['open', 'acknowledged', 'resolved'] as const;

/**
 * Peregrine's tools for an MCP client such as Claude Code: the same incidents, logs,
 * analyses, inventory and skills the central service works with. Results are masked
 * like everything else that goes to a model.
 */
export function createPeregrineMcpServer(context: McpContext): McpServer {
  const { db, config } = context;
  const server = new McpServer(
    { name: 'peregrine', version: context.version },
    {
      instructions:
        'Peregrine monitors web projects. Start with list_incidents, then get_incident for the timeline, logs and AI analysis. get_project and get_skill give the project context and skills to use while fixing. Acknowledge an incident when you start working on it.',
    },
  );

  const result = (value: unknown) => ({
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(maskValue(value, context.mask).value, null, 2),
      },
    ],
  });
  const failure = (message: string) => ({
    content: [{ type: 'text' as const, text: message }],
    isError: true,
  });
  const scope = context.projectIds;
  const projects = config.projects.filter((p) => scope.includes(p.id));
  const projectOf = (id: string) => projects.find((p) => p.id === id);
  const inScope = (row: { projectId: string }) => scope.includes(row.projectId);
  const unknownProject = (id: string) =>
    failure(`There is no project "${id}". Projects: ${projects.map((p) => p.id).join(', ')}.`);
  const readOnly = { readOnlyHint: true, openWorldHint: false };

  server.registerTool(
    'list_projects',
    {
      title: 'List projects',
      description:
        'Every project with the names of its owners by role, how many of its servers report and how many incidents are open by severity.',
      inputSchema: {},
      annotations: readOnly,
    },
    async () => result(await listProjectSummaries(db, { projectIds: scope })),
  );

  server.registerTool(
    'list_incidents',
    {
      title: 'List incidents',
      description:
        'Incidents, most severe and most recent first. By default the open and acknowledged ones.',
      inputSchema: {
        project: z.string().optional().describe('only this project id'),
        status: z
          .enum([...STATUSES, 'all'])
          .optional()
          .describe('default: open and acknowledged'),
        limit: z.number().int().min(1).max(200).optional(),
      },
      annotations: readOnly,
    },
    async ({ project, status, limit }) => {
      if (project && !projectOf(project)) return unknownProject(project);
      const statuses: IncidentStatus[] =
        status === 'all' ? [...STATUSES] : status ? [status] : ['open', 'acknowledged'];
      const rows = await listIncidents(db, {
        ...(project ? { projectId: project } : {}),
        projectIds: scope,
        statuses,
        limit: limit ?? 50,
      });
      return result(
        rows.map((i) => ({
          id: i.id,
          project: i.projectId,
          server: i.serverId,
          severity: i.severity,
          status: i.status,
          title: i.title,
          occurrences: i.occurrences,
          openedAt: i.openedAt,
          lastSeenAt: i.lastSeenAt,
        })),
      );
    },
  );

  server.registerTool(
    'get_incident',
    {
      title: 'Incident details',
      description:
        'One incident with its details, timeline, Jira issue, the newest AI analysis and the log groups from the 30 minutes before it was last seen.',
      inputSchema: { id: z.number().int().positive() },
      annotations: readOnly,
    },
    async ({ id }) => {
      const found = await getIncident(db, id);
      if (!found || !inScope(found.incident)) return failure(`There is no incident ${id}.`);
      const [jira, ai, readings] = await Promise.all([
        getJiraIssue(db, id),
        getLatestAnalysis(db, id),
        logsAroundIncident(db, found.incident),
      ]);
      return result({
        incident: found.incident,
        timeline: found.timeline.map((e) => ({
          at: e.occurredAt,
          type: e.type,
          person: e.personId,
          ...(e.details as Record<string, unknown>),
        })),
        jira: jira ? { issue: jira.issueKey, fixReportedAt: jira.fixReportedAt } : null,
        aiAnalysis: ai
          ? {
              status: ai.analysis.status,
              model: ai.analysis.model,
              finishedAt: ai.analysis.finishedAt,
              ...(ai.analysis.analysis as Record<string, unknown> | null),
              toolsUsed: ai.toolCalls.map((c) => c.tool),
            }
          : null,
        logs: groupLogs(readings),
      });
    },
  );

  server.registerTool(
    'get_incident_trend',
    {
      title: 'Incidents over time',
      description:
        'How many incidents were opened in each day, week or month, by severity or project, and how many were resolved. Use it instead of counting incidents from list_incidents.',
      inputSchema: {
        project: z.string().optional().describe('only this project id'),
        period: z.enum(['day', 'week', 'month']).describe('weeks begin on Monday'),
        last: z
          .number()
          .int()
          .min(1)
          .max(60)
          .describe('how many periods, ending with the current one, which is not over yet'),
        groupBy: z.enum(['severity', 'project']).optional().describe('default: severity'),
        timeZone,
      },
      annotations: readOnly,
    },
    async ({ project, period, last, groupBy, timeZone: zone }) => {
      if (project && !projectOf(project)) return unknownProject(project);
      return result(
        await incidentTrend(db, {
          projectIds: project ? [project] : scope,
          period,
          last,
          groupBy: groupBy ?? 'severity',
          timeZone: zone ?? 'UTC',
        }),
      );
    },
  );

  server.registerTool(
    'get_server_load',
    {
      title: 'Server load over time',
      description:
        "CPU and memory use (averages) and the fullest disk (highest value) of a project's servers over the last hours, in percent, at even intervals. An interval without readings is missing.",
      inputSchema: {
        project: z.string(),
        server: z.string().optional().describe('only this server id'),
        hours: z.number().int().min(1).max(744).describe('24 for a day, 168 for a week'),
        timeZone,
      },
      annotations: readOnly,
    },
    async ({ project, server: serverId, hours, timeZone: zone }) => {
      if (!projectOf(project)) return unknownProject(project);
      const load = await serverLoad(db, {
        projectId: project,
        ...(serverId ? { serverId } : {}),
        hours,
      });
      // `2026-12-22 14:30`
      const time = new Intl.DateTimeFormat('sv-SE', {
        dateStyle: 'short',
        timeStyle: 'short',
        timeZone: zone ?? 'UTC',
      });
      return result({
        intervalMinutes: load.intervalMinutes,
        servers: load.servers.map(({ serverId: id, points }) => ({
          server: id,
          at: points.map((p) => time.format(p.at)),
          cpuPercent: points.map((p) => p.cpuPercent),
          memoryPercent: points.map((p) => p.memoryPercent),
          fullestDiskPercent: points.map((p) => p.diskPercent),
        })),
      });
    },
  );

  server.registerTool(
    'get_project',
    {
      title: 'Project',
      description:
        "A project's description, stack, servers, owners by role, the skills it has and its context.md: what to know before changing it.",
      inputSchema: { project: z.string() },
      annotations: readOnly,
    },
    ({ project }) => {
      const loaded = projectOf(project);
      if (!loaded) return Promise.resolve(unknownProject(project));
      const p = loaded.project;
      return Promise.resolve(
        result({
          id: loaded.id,
          name: p.name,
          description: p.description ?? null,
          stack: p.stack,
          servers: p.servers,
          hosted: p.hosted.map(({ provider, id }) => ({ provider, id })),
          owners: p.owners,
          jira: p.jira?.projectKey ?? null,
          mcpServers: Object.keys(loaded.mcp?.mcpServers ?? {}),
          skills: loaded.skills.map((s) => ({ name: s.name, description: s.description })),
          context: loaded.context ?? null,
        }),
      );
    },
  );

  server.registerTool(
    'get_skill',
    {
      title: 'Project skill',
      description:
        "The full instructions of one of a project's skills (from get_project), for diagnosing or fixing its problems.",
      inputSchema: { project: z.string(), name: z.string() },
      annotations: readOnly,
    },
    async ({ project, name }) => {
      const loaded = projectOf(project);
      if (!loaded) return unknownProject(project);
      const skill = loaded.skills.find((s) => s.name === name);
      if (!skill) {
        return failure(
          `Project ${project} has no skill "${name}". Skills: ${loaded.skills.map((s) => s.name).join(', ') || 'none'}.`,
        );
      }
      const text = await readFile(join(config.root, skill.file), 'utf8');
      return result({ name: skill.name, description: skill.description, skill: text });
    },
  );

  server.registerTool(
    'get_inventory',
    {
      title: 'Project inventory',
      description:
        "What runs on a project's servers: each server's agent status and its components with versions, plus open vulnerability findings.",
      inputSchema: {
        project: z.string(),
        server: z.string().optional().describe('only this server id'),
      },
      annotations: readOnly,
    },
    async ({ project, server: serverId }) => {
      if (!projectOf(project)) return unknownProject(project);
      const [servers, components, findings] = await Promise.all([
        listServers(db, { projectId: project }),
        listInventory(db, { projectId: project, ...(serverId ? { serverId } : {}) }),
        listFindings(db, { projectId: project }),
      ]);
      return result({
        servers: servers
          .filter((s) => !serverId || s.serverId === serverId)
          .map(({ serverId: id, hostname, environment, status, lastReceivedAt, agent }) => ({
            id,
            hostname,
            environment,
            status,
            lastReceivedAt,
            agent,
          })),
        components: components.map(({ serverId: s, name, version, purl, location }) => ({
          server: s,
          name,
          version,
          purl,
          location,
        })),
        findings: findings
          .filter((f) => !serverId || f.serverId === serverId)
          .map((f) => ({
            server: f.serverId,
            purl: f.purl,
            advisory: f.advisoryId,
            severity: f.severity,
            summary: f.summary,
            fixedVersions: f.fixedVersions,
          })),
      });
    },
  );

  server.registerTool(
    'list_vulnerabilities',
    {
      title: 'List vulnerabilities',
      description:
        'Open vulnerability findings, most severe first: which component, where it runs, the advisory and the versions that fix it.',
      inputSchema: {
        project: z.string().optional().describe('only this project id'),
        minSeverity: z.enum(['low', 'medium', 'high', 'critical']).optional(),
        limit: z.number().int().min(1).max(200).optional().describe('default: 50'),
      },
      annotations: readOnly,
    },
    async ({ project, minSeverity, limit }) => {
      if (project && !projectOf(project)) return unknownProject(project);
      const rows = (
        await listFindings(db, {
          ...(project ? { projectId: project } : {}),
          ...(minSeverity ? { minSeverity } : {}),
        })
      ).filter(inScope);
      return result({
        total: rows.length,
        findings: rows.slice(0, limit ?? 50).map((f) => ({
          project: f.projectId,
          server: f.serverId,
          component: f.name,
          version: f.version,
          fixedVersions: f.fixedVersions,
          severity: f.severity,
          advisory: f.advisoryId,
          summary: f.summary,
          firstFoundAt: f.firstFoundAt,
        })),
      });
    },
  );

  server.registerTool(
    'find_component',
    {
      title: 'Find a component',
      description:
        'Where a package, runtime or service runs across projects and in which version, lowest version first.',
      inputSchema: {
        name: z.string().min(1).describe('exact name, such as next or openssl'),
        below: z.string().optional().describe('only versions below this one'),
        atLeast: z.string().optional().describe('only this version or later'),
      },
      annotations: readOnly,
    },
    async ({ name, below, atLeast }) => {
      const rows = (
        await findComponents(db, {
          name,
          ...(below ? { below } : {}),
          ...(atLeast ? { atLeast } : {}),
        })
      ).filter(inScope);
      return result({
        total: rows.length,
        components: rows.slice(0, 100).map((c) => ({
          project: c.projectId,
          server: c.serverId,
          name: c.name,
          version: c.version,
          location: c.location,
        })),
      });
    },
  );

  server.registerTool(
    'acknowledge_incident',
    {
      title: 'Acknowledge an incident',
      description: `Say that ${context.person.name} is looking into an open incident. It still resolves on its own when the problem clears.`,
      inputSchema: { id: z.number().int().positive() },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async ({ id }) => {
      const found = await getIncident(db, id);
      if (!found || !inScope(found.incident)) return failure(`There is no incident ${id}.`);
      try {
        const incident = await acknowledgeIncident(db, id, context.person.personId);
        return result({
          id: incident.id,
          status: incident.status,
          acknowledgedBy: incident.acknowledgedBy,
        });
      } catch (error) {
        if (error instanceof IncidentError) return failure(error.message);
        throw error;
      }
    },
  );

  return server;
}

export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}
