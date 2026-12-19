import { durationSeconds, type Rule } from '@peregrine/schema';
import type { LoadedConfig } from './loader.js';

/**
 * Rules that apply to a project: the root defaults with the project's overrides
 * applied, followed by the project's own rules. Disabled rules are left out.
 */
export function effectiveRules(config: LoadedConfig, projectId: string): Rule[] {
  const project = config.projects.find((p) => p.id === projectId);
  if (!project) throw new Error(`Unknown project "${projectId}"`);

  const overrides = new Map((project.rules?.overrides ?? []).map((o) => [o.id, o]));
  const inherited = (config.rules?.rules ?? []).map((rule): Rule => {
    const override = overrides.get(rule.id);
    if (!override) return rule;
    return { ...rule, ...override } as Rule;
  });

  return [...inherited, ...(project.rules?.rules ?? [])].filter((rule) => rule.enabled);
}

/** Used when a project has no heartbeat rule, so silence is still noticed. */
export const DEFAULT_SILENCE_SECONDS = 15 * 60;

/**
 * How long a project's agents may stay quiet before they count as silent: the
 * shortest `missingFor` of the project's heartbeat rules.
 */
export function silenceThresholdSeconds(config: LoadedConfig, projectId: string): number {
  const thresholds = effectiveRules(config, projectId)
    .filter((rule) => rule.type === 'heartbeat')
    .map((rule) => durationSeconds(rule.missingFor));
  return thresholds.length > 0 ? Math.min(...thresholds) : DEFAULT_SILENCE_SECONDS;
}
