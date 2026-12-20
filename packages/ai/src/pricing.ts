/** US dollars per million tokens. */
export interface Pricing {
  input: number;
  output: number;
  /** Writing the prompt cache; 1.25 × input when not given. */
  cacheWrite?: number | undefined;
  /** Reading the prompt cache; 0.1 × input when not given. */
  cacheRead?: number | undefined;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
}

/** Claude's list prices; a model not listed needs `ai.pricing` in peregrine.yaml. */
export const CLAUDE_PRICING: Record<string, Pricing> = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2 },
};

export const NO_USAGE: TokenUsage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheWriteTokens: 0,
  cacheReadTokens: 0,
};

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
  };
}

export function costUsd(usage: TokenUsage, pricing: Pricing): number {
  const perToken = (perMillion: number) => perMillion / 1_000_000;
  return (
    usage.inputTokens * perToken(pricing.input) +
    usage.outputTokens * perToken(pricing.output) +
    usage.cacheWriteTokens * perToken(pricing.cacheWrite ?? pricing.input * 1.25) +
    usage.cacheReadTokens * perToken(pricing.cacheRead ?? pricing.input * 0.1)
  );
}
