import type { GroupedLog } from './logs.js';
import type { MaskOptions } from './mask.js';
import { buildAnalysisPrompt, type IncidentFacts, type ProjectKnowledge } from './prompt.js';
import type { AiProvider, AiTool, AnalysisOutcome } from './provider.js';
import { guardTools, type ToolCallRecord } from './tools.js';

export interface AnalyzeIncidentOptions {
  provider: AiProvider;
  project: ProjectKnowledge;
  incident: IncidentFacts;
  logs: GroupedLog[];
  /** The project's tools, from its MCP servers. */
  tools: AiTool[];
  mask: MaskOptions;
  maxToolCalls: number;
  maxCostUsd: number;
  onToolCall: (record: ToolCallRecord) => Promise<void> | void;
}

export interface AnalyzeIncidentResult extends AnalysisOutcome {
  /** What masking replaced in the prompt, by kind. */
  masked: Record<string, number>;
}

/**
 * Analyses an incident with the provider. Nothing reaches the provider unmasked: the
 * prompt is masked when it is built, and tool inputs and results when tools run.
 */
export async function analyzeIncident(
  options: AnalyzeIncidentOptions,
): Promise<AnalyzeIncidentResult> {
  const { system, prompt, masked } = buildAnalysisPrompt(
    options.project,
    options.incident,
    options.logs,
    options.mask,
  );
  const tools = guardTools(options.tools, {
    mask: options.mask,
    maxCalls: options.maxToolCalls,
    onCall: options.onToolCall,
  });
  const outcome = await options.provider.analyze({
    system,
    prompt,
    tools,
    maxCostUsd: options.maxCostUsd,
  });
  return { ...outcome, masked };
}
