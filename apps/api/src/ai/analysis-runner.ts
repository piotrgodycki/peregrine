import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Logger } from '@nestjs/common';
import {
  type AiProvider,
  analyzeIncident,
  connectMcpTools,
  groupLogs,
  type McpToolset,
  type ProjectKnowledge,
  type RemoteMcpServer,
} from '@peregrine/ai';
import type { LoadedConfig, LoadedProject } from '@peregrine/config';
import {
  type AiAnalysisRow,
  aiSettingsFor,
  claimDueAnalysis,
  type Executor,
  failAnalysisAttempt,
  finishAnalysis,
  getIncident,
  type IncidentRow,
  logsAroundIncident,
  monthlySpendUsd,
  recordToolCall,
} from '@peregrine/db';
import { resolveSecretsIn, secretValues } from '../runtime/secrets.js';

export interface AnalysisRunnerDeps {
  db: Executor;
  config: LoadedConfig;
  provider: AiProvider;
  env: Record<string, string | undefined>;
  logger: Logger;
  /** For tests: how MCP servers are reached. */
  mcpFetch?: typeof fetch;
  now?: () => Date;
}

export interface RunSummary {
  done: number;
  /** Ended without an analysis: budget, refusal, invalid output or skipped. */
  ended: number;
  retrying: number;
  failed: number;
}

/**
 * Runs the queued analyses one at a time. Each gets the project's knowledge and its
 * MCP tools, within the per-incident limit and what is left of the monthly budget.
 */
export class AnalysisRunner {
  private readonly now: () => Date;

  constructor(private readonly deps: AnalysisRunnerDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  async runDue(limit = 10): Promise<RunSummary> {
    const summary: RunSummary = { done: 0, ended: 0, retrying: 0, failed: 0 };
    for (let i = 0; i < limit; i++) {
      const claimed = await claimDueAnalysis(this.deps.db, this.now());
      if (!claimed) break;
      const outcome = await this.run(claimed.analysis, claimed.incident);
      summary[outcome]++;
    }
    return summary;
  }

  private async run(analysis: AiAnalysisRow, incident: IncidentRow): Promise<keyof RunSummary> {
    const { db, config, provider, logger } = this.deps;
    const settings = aiSettingsFor(config, incident.projectId);
    const project = config.projects.find((p) => p.id === incident.projectId);
    if (!settings || !project) {
      await finishAnalysis(
        db,
        analysis.id,
        { status: 'skipped', detail: `AI analysis is off for project ${incident.projectId}` },
        this.now(),
      );
      return 'ended';
    }

    const spent = await monthlySpendUsd(db, this.now());
    const left = settings.budget.monthlyUsd - spent;
    if (left <= 0) {
      await finishAnalysis(
        db,
        analysis.id,
        {
          status: 'skipped',
          detail: `the monthly AI budget of $${settings.budget.monthlyUsd} is spent`,
        },
        this.now(),
      );
      logger.warn(`Analysis of incident ${incident.id} skipped: the monthly budget is spent`);
      return 'ended';
    }

    const secrets = secretValues(
      config.secrets.map((s) => s.name),
      this.deps.env,
    );
    const toolset = settings.maxToolCalls > 0 ? await this.connectTools(project) : undefined;
    try {
      const found = await getIncident(db, incident.id);
      const result = await analyzeIncident({
        provider,
        project: await knowledgeOf(config, project),
        incident: {
          ...incident,
          details: incident.details as Record<string, unknown>,
          timeline: (found?.timeline ?? []).map((e) => ({
            type: e.type,
            occurredAt: e.occurredAt,
            details: e.details as Record<string, unknown>,
          })),
        },
        logs: groupLogs(await logsAroundIncident(db, incident)),
        tools: toolset?.tools ?? [],
        mask: { secrets },
        maxToolCalls: settings.maxToolCalls,
        maxCostUsd: Math.min(settings.budget.perIncidentUsd, left),
        onToolCall: (call) => recordToolCall(db, analysis.id, call),
      });
      await finishAnalysis(
        db,
        analysis.id,
        {
          status: result.stop === 'done' ? 'done' : result.stop,
          model: result.model,
          usage: result.usage,
          costUsd: result.costUsd,
          masked: result.masked,
          ...(result.analysis ? { analysis: result.analysis } : {}),
          ...(result.detail ? { detail: result.detail } : {}),
        },
        this.now(),
      );
      logger.log(
        `Incident ${incident.id}: analysis ${result.stop}${result.analysis ? ` (${result.analysis.priority})` : ''}, $${result.costUsd.toFixed(4)}`,
      );
      return result.stop === 'done' ? 'done' : 'ended';
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const outcome = await failAnalysisAttempt(db, analysis, message, 0, this.now());
      logger.error(`Analysis of incident ${incident.id} failed (${outcome}): ${message}`);
      return outcome;
    } finally {
      await toolset?.close();
    }
  }

  /** The project's HTTP MCP servers whose secrets are set; the rest are logged and left out. */
  private async connectTools(project: LoadedProject): Promise<McpToolset | undefined> {
    const servers: Record<string, RemoteMcpServer> = {};
    for (const [name, server] of Object.entries(project.mcp?.mcpServers ?? {})) {
      if (server.type !== 'http') continue;
      const headers: Record<string, string> = {};
      let complete = true;
      for (const [key, value] of Object.entries(server.headers)) {
        const resolved = resolveSecretsIn(value, this.deps.env);
        if (resolved === undefined) complete = false;
        else headers[key] = resolved;
      }
      if (!complete) {
        this.deps.logger.warn(`${project.id}: MCP server ${name} left out, a secret is not set`);
        continue;
      }
      servers[name] = { url: server.url, headers };
    }
    if (Object.keys(servers).length === 0) return undefined;

    const toolset = await connectMcpTools(servers, project.project.ai.tools, {
      ...(this.deps.mcpFetch ? { fetch: this.deps.mcpFetch } : {}),
    });
    for (const { server, error } of toolset.failed) {
      this.deps.logger.warn(`${project.id}: MCP server ${server} is unreachable: ${error}`);
    }
    return toolset;
  }
}

/** Name, stack, context.md and the skills of a project, with skill bodies from disk. */
export async function knowledgeOf(
  config: LoadedConfig,
  project: LoadedProject,
): Promise<ProjectKnowledge> {
  const skills = await Promise.all(
    project.skills.map(async (skill) => {
      const text = await readFile(join(config.root, skill.file), 'utf8');
      const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
      return { name: skill.name, description: skill.description, body };
    }),
  );
  return {
    id: project.id,
    name: project.project.name,
    ...(project.project.description ? { description: project.project.description } : {}),
    stack: project.project.stack,
    ...(project.context ? { context: project.context } : {}),
    skills,
  };
}
