import type { LoggerService } from '@nestjs/common';
import type { LoadedConfig } from '@peregrine/config';
import { type AiProvider, createClaudeProvider } from '@peregrine/ai';
import { resolveSecret } from '../runtime/secrets.js';

/**
 * The AI provider for `ai` in peregrine.yaml. Undefined without that section, or when
 * the API key is missing from the environment, which is logged: incidents are still
 * handled, only without analyses.
 */
export function aiProviderFor(
  config: LoadedConfig,
  env: Record<string, string | undefined>,
  logger: LoggerService,
): AiProvider | undefined {
  const ai = config.peregrine.ai;
  if (!ai) return undefined;
  const apiKey = resolveSecret(ai.apiKey, env);
  if (!apiKey) {
    logger.warn(`AI analysis is off: ${ai.apiKey} is not set in the environment`, 'AI');
    return undefined;
  }
  return createClaudeProvider({
    apiKey,
    model: ai.model,
    effort: ai.effort,
    ...(ai.pricing ? { pricing: ai.pricing } : {}),
  });
}
