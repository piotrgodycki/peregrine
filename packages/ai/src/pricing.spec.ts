import { describe, expect, it } from 'vitest';
import { addUsage, CLAUDE_PRICING, costUsd, NO_USAGE } from './pricing.js';

describe('costUsd', () => {
  it('prices input, output and the prompt cache', () => {
    const usage = addUsage(NO_USAGE, {
      inputTokens: 100_000,
      outputTokens: 10_000,
      cacheWriteTokens: 20_000,
      cacheReadTokens: 50_000,
    });
    // 0.4 + 0.2 + 20k × 5/M (0.1) + 50k × 0.2/M (0.01)
    expect(
      costUsd(usage, CLAUDE_PRICING['claude-opus-5-5'] ?? { input: 0, output: 0 }),
    ).toBeCloseTo(0.71, 6);
  });
});
