import type { Rule } from '@peregrine/schema';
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
