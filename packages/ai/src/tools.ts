import { maskText, type MaskOptions } from './mask.js';
import type { AiTool } from './provider.js';

/** One tool call, as the audit log keeps it. Input and output are masked. */
export interface ToolCallRecord {
  tool: string;
  input: Record<string, unknown>;
  ok: boolean;
  /** The masked result, or the error. */
  output: string;
  durationMs: number;
  startedAt: Date;
}

export interface GuardOptions {
  mask: MaskOptions;
  /** Calls allowed per analysis; later calls are refused without running. */
  maxCalls: number;
  /** Longest result passed to the model, in characters. */
  maxResultChars?: number;
  onCall: (record: ToolCallRecord) => Promise<void> | void;
  now?: () => Date;
}

/**
 * Wraps tools so that every call is counted, limited, masked on the way in and out of
 * the model, and written to the audit log, whatever the provider.
 */
export function guardTools(tools: AiTool[], options: GuardOptions): AiTool[] {
  const now = options.now ?? (() => new Date());
  const maxChars = options.maxResultChars ?? 20_000;
  let calls = 0;

  return tools.map((tool) => ({
    ...tool,
    async run(input) {
      const startedAt = now();
      const record = async (ok: boolean, output: string) => {
        await options.onCall({
          tool: tool.name,
          input: JSON.parse(maskText(JSON.stringify(input), options.mask).text) as Record<
            string,
            unknown
          >,
          ok,
          output,
          durationMs: now().getTime() - startedAt.getTime(),
          startedAt,
        });
      };

      calls++;
      if (calls > options.maxCalls) {
        const refusal = `Tool call limit of ${options.maxCalls} reached. Finish the analysis with what you have.`;
        await record(false, refusal);
        throw new Error(refusal);
      }
      try {
        const raw = await tool.run(input);
        const masked = maskText(raw, options.mask).text;
        const output =
          masked.length > maxChars
            ? `${masked.slice(0, maxChars)}\n[cut: ${masked.length - maxChars} more characters]`
            : masked;
        await record(true, output);
        return output;
      } catch (error) {
        const message = maskText(
          error instanceof Error ? error.message : String(error),
          options.mask,
        ).text;
        await record(false, message);
        // The runner passes only the message on to the model; it is masked.
        throw new Error(message, { cause: error });
      }
    },
  }));
}
