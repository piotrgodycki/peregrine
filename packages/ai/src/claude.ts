import Anthropic from '@anthropic-ai/sdk';
import { betaTool } from '@anthropic-ai/sdk/helpers/beta/json-schema';
import { incidentAnalysis, incidentAnalysisJsonSchema } from './analysis.js';
import {
  addUsage,
  CLAUDE_PRICING,
  costUsd,
  NO_USAGE,
  type Pricing,
  type TokenUsage,
} from './pricing.js';
import type { AiProvider, AnalysisOutcome, AnalysisRequest } from './provider.js';

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface ClaudeProviderOptions {
  apiKey: string;
  model: string;
  effort: Effort;
  /** Prices of models outside the built-in list. */
  pricing?: Pricing;
  /** Tool-use turns per analysis, a backstop next to the cost limit. */
  maxTurns?: number;
  /** For tests: a stand-in for the Claude API. */
  baseURL?: string;
  fetch?: typeof fetch;
}

/** Claude through the official Anthropic SDK and its tool runner. */
export function createClaudeProvider(options: ClaudeProviderOptions): AiProvider {
  const client = new Anthropic({
    apiKey: options.apiKey,
    ...(options.baseURL ? { baseURL: options.baseURL } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  const pricingFor = (model: string): Pricing => {
    const pricing = CLAUDE_PRICING[model] ?? options.pricing;
    if (!pricing) throw new Error(`no pricing for ${model}: set ai.pricing in peregrine.yaml`);
    return pricing;
  };
  // Fail at startup rather than at the first incident.
  pricingFor(options.model);

  return {
    name: 'claude',
    model: options.model,

    async analyze(request: AnalysisRequest): Promise<AnalysisOutcome> {
      let usage: TokenUsage = NO_USAGE;
      let cost = 0;
      let model = options.model;

      const runner = client.beta.messages.toolRunner({
        model: options.model,
        max_tokens: 16_000,
        max_iterations: options.maxTurns ?? 25,
        // Full history each turn: nothing of the conversation is kept by the API between turns.
        thread: false,
        // A request Claude declines is retried on the model the API picks for that kind of refusal.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        system: [{ type: 'text', text: request.system, cache_control: { type: 'ephemeral' } }],
        messages: [{ role: 'user', content: request.prompt }],
        output_config: {
          effort: options.effort,
          format: { type: 'json_schema', schema: incidentAnalysisJsonSchema },
        },
        tools: request.tools.map((tool) =>
          betaTool({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
            run: (input) => tool.run(input),
          }),
        ),
      });

      let last: Anthropic.Beta.Messages.BetaMessage | undefined;
      for await (const message of runner) {
        last = message;
        model = message.model;
        const turn: TokenUsage = {
          inputTokens: message.usage.input_tokens,
          outputTokens: message.usage.output_tokens,
          cacheWriteTokens: message.usage.cache_creation_input_tokens ?? 0,
          cacheReadTokens: message.usage.cache_read_input_tokens ?? 0,
        };
        usage = addUsage(usage, turn);
        cost += costUsd(turn, pricingFor(message.model));
        if (cost >= request.maxCostUsd && message.stop_reason === 'tool_use') {
          return { stop: 'budget', model, usage, costUsd: cost };
        }
      }

      if (!last) return { stop: 'invalid-output', model, usage, costUsd: cost, detail: 'no reply' };
      if (last.stop_reason === 'refusal') {
        return {
          stop: 'refusal',
          model,
          usage,
          costUsd: cost,
          detail: last.stop_details?.explanation ?? last.stop_details?.category ?? 'declined',
        };
      }
      const text = last.content
        .flatMap((block) => (block.type === 'text' ? [block.text] : []))
        .join('');
      const parsed = incidentAnalysis.safeParse(parseJson(text));
      if (last.stop_reason !== 'end_turn' || !parsed.success) {
        return {
          stop: 'invalid-output',
          model,
          usage,
          costUsd: cost,
          detail: `stopped with ${last.stop_reason ?? 'no reason'}${parsed.success ? '' : `; ${parsed.error.message}`}`,
        };
      }
      return { stop: 'done', analysis: parsed.data, model, usage, costUsd: cost };
    },
  };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
