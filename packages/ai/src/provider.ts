import type { IncidentAnalysis } from './analysis.js';
import type { TokenUsage } from './pricing.js';

/** A tool the model may call during an analysis. */
export interface AiTool {
  /** Letters, digits, `_` and `-`, at most 64 characters. */
  name: string;
  description: string;
  /** JSON Schema of an object. */
  inputSchema: Record<string, unknown> & { type: 'object' };
  /** The result as text; a thrown error is reported to the model as a failed call. */
  run(input: Record<string, unknown>): Promise<string>;
}

export interface AnalysisRequest {
  /** Instructions that are the same for every incident. */
  system: string;
  /** The incident and its project, already masked. */
  prompt: string;
  tools: AiTool[];
  /** The analysis stops when its cost reaches this many US dollars. */
  maxCostUsd: number;
}

export type AnalysisStop =
  /** The model returned an analysis. */
  | 'done'
  /** The cost limit was reached first. */
  | 'budget'
  /** The provider declined the request. */
  | 'refusal'
  /** The model's answer did not match the analysis schema, or it ran out of turns. */
  | 'invalid-output';

export interface AnalysisOutcome {
  stop: AnalysisStop;
  analysis?: IncidentAnalysis;
  /** The model that answered, which can differ from the one asked for after a fallback. */
  model: string;
  usage: TokenUsage;
  costUsd: number;
  /** Provider's explanation when it did not return an analysis. */
  detail?: string;
}

/** An AI service that can analyse incidents. Claude is the first one. */
export interface AiProvider {
  readonly name: string;
  readonly model: string;
  analyze(request: AnalysisRequest): Promise<AnalysisOutcome>;
}
