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

/** A file attached to a question. */
export interface ChatAttachment {
  name: string;
  kind: 'image' | 'pdf' | 'text';
  /** Of an image: PNG, JPEG, GIF or WebP. */
  mediaType: string;
  data: Buffer;
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
  files?: ChatAttachment[];
}

export interface ChatRequest {
  /** Instructions that are the same for every conversation. */
  system: string;
  /** The conversation up to the question to answer, already masked. */
  messages: ChatTurn[];
  tools: AiTool[];
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  /**
   * The answer stops when its cost reaches this many US dollars. A conversation with
   * attachments that would cost as much to read is not sent at all.
   */
  maxCostUsd: number;
  /** Stops the answer, for example when the person closes the page. */
  signal: AbortSignal;
  /** Called with each piece of the answer as the model writes it. */
  onText: (text: string) => void;
}

export interface ChatOutcome {
  stop:
    | 'done'
    /** The signal stopped it. */
    | 'stopped'
    /** The answer reached the longest length allowed. */
    | 'length'
    | 'budget'
    | 'refusal'
    /** The provider could not be reached or failed. */
    | 'failed';
  model: string;
  usage: TokenUsage;
  costUsd: number;
  /** Why it failed, for the log. */
  detail?: string;
}

/** An AI service that can analyse incidents. Claude is the first one. */
export interface AiProvider {
  readonly name: string;
  readonly model: string;
  analyze(request: AnalysisRequest): Promise<AnalysisOutcome>;
  /**
   * Answers in a conversation. Does not throw: whatever ends the answer, the outcome says
   * what it cost. A provider without it cannot serve the panel's chat.
   */
  chat?(request: ChatRequest): Promise<ChatOutcome>;
}
