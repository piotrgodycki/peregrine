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
import type {
  AiProvider,
  AnalysisOutcome,
  AnalysisRequest,
  ChatOutcome,
  ChatRequest,
  ChatTurn,
} from './provider.js';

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
        const turn = usageOf(message);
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

    async chat(request: ChatRequest): Promise<ChatOutcome> {
      let usage: TokenUsage = NO_USAGE;
      let cost = 0;
      let model = options.model;
      // The turn being written: a stopped or broken turn never reports its final usage.
      let open: { usage: TokenUsage; characters: number } | undefined;
      const count = (turn: TokenUsage) => {
        usage = addUsage(usage, turn);
        cost += costUsd(turn, pricingFor(model));
      };
      const end = (stop: ChatOutcome['stop'], detail?: string): ChatOutcome => {
        if (open) {
          const written = Math.ceil(open.characters / CHARACTERS_PER_TOKEN);
          count({
            ...open.usage,
            outputTokens: Math.max(open.usage.outputTokens, written),
          });
          open = undefined;
        }
        return { stop, model, usage, costUsd: cost, ...(detail ? { detail } : {}) };
      };

      let wrote = false;
      let pendingBreak = false;
      const write = (text: string) => {
        if (!text) return;
        // Text of separate blocks, such as before and after a tool call, reads as paragraphs.
        request.onText(pendingBreak ? `\n\n${text}` : text);
        pendingBreak = false;
        wrote = true;
      };

      try {
        const messages = request.messages.map((m) => ({ role: m.role, content: contentOf(m) }));
        if (request.messages.some((m) => m.files?.length)) {
          // A long PDF can cost more than the whole answer may; counting its tokens is free.
          const { input_tokens } = await client.beta.messages.countTokens(
            { model: options.model, system: request.system, messages },
            { signal: request.signal },
          );
          const reading = costUsd(
            { ...NO_USAGE, cacheWriteTokens: input_tokens },
            pricingFor(options.model),
          );
          if (reading >= request.maxCostUsd) return end('budget');
        }

        const runner = client.beta.messages.toolRunner(
          {
            model: options.model,
            max_tokens: 16_000,
            max_iterations: options.maxTurns ?? 25,
            stream: true,
            thread: false,
            betas: ['server-side-fallback-2026-07-01'],
            fallbacks: 'default',
            // Caches the growing conversation between tool calls and questions.
            cache_control: { type: 'ephemeral' },
            system: [{ type: 'text', text: request.system, cache_control: { type: 'ephemeral' } }],
            messages,
            output_config: { effort: request.effort },
            tools: request.tools.map((tool) =>
              betaTool({
                name: tool.name,
                description: tool.description,
                inputSchema: tool.inputSchema,
                run: (input) => tool.run(input),
              }),
            ),
          },
          { signal: request.signal },
        );

        for await (const stream of runner) {
          for await (const event of stream) {
            if (event.type === 'message_start') {
              model = event.message.model;
              open = { usage: usageOf(event.message), characters: 0 };
            } else if (event.type === 'content_block_start') {
              if (event.content_block.type === 'text') {
                pendingBreak = wrote;
                write(event.content_block.text);
              }
            } else if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
              if (open) open.characters += event.delta.text.length;
              write(event.delta.text);
            }
          }
          const message = await stream.finalMessage();
          model = message.model;
          open = undefined;
          count(usageOf(message));

          const wantsTools = message.content.some((b) => b.type === 'tool_use');
          if (message.stop_reason === 'refusal') return end('refusal');
          if (message.stop_reason === 'max_tokens') return end('length');
          if (message.stop_reason !== 'tool_use') {
            // Any other stop can leave a tool call cut off; leaving the loop keeps it from running.
            return wantsTools && message.stop_reason !== 'end_turn'
              ? end('failed', `stopped with ${message.stop_reason ?? 'no reason'}`)
              : end('done');
          }
          if (cost >= request.maxCostUsd) return end('budget');
        }
        return end('failed', 'the tool-use turns ran out');
      } catch (error) {
        if (request.signal.aborted) return end('stopped');
        return end('failed', error instanceof Error ? error.message : String(error));
      }
    },
  };
}

/** A rough size of a token, only for turns that ended before the API reported their usage. */
const CHARACTERS_PER_TOKEN = 3;

/** A turn's attachments, each with its name, followed by its text. */
function contentOf(turn: ChatTurn): string | Anthropic.Beta.Messages.BetaContentBlockParam[] {
  if (!turn.files?.length) return turn.text;
  return [
    ...turn.files.flatMap((file): Anthropic.Beta.Messages.BetaContentBlockParam[] => {
      if (file.kind === 'image') {
        const media_type =
          file.mediaType as Anthropic.Beta.Messages.BetaBase64ImageSource['media_type'];
        return [
          { type: 'text', text: `Attached image: ${file.name}` },
          {
            type: 'image',
            source: { type: 'base64', media_type, data: file.data.toString('base64') },
          },
        ];
      }
      return [
        {
          type: 'document',
          title: file.name,
          source:
            file.kind === 'pdf'
              ? {
                  type: 'base64',
                  media_type: 'application/pdf',
                  data: file.data.toString('base64'),
                }
              : { type: 'text', media_type: 'text/plain', data: file.data.toString('utf8') },
        },
      ];
    }),
    { type: 'text', text: turn.text },
  ];
}

function usageOf(message: Anthropic.Beta.Messages.BetaMessage): TokenUsage {
  return {
    inputTokens: message.usage.input_tokens,
    outputTokens: message.usage.output_tokens,
    cacheWriteTokens: message.usage.cache_creation_input_tokens ?? 0,
    cacheReadTokens: message.usage.cache_read_input_tokens ?? 0,
  };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
