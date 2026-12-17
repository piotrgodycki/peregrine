import { resolve } from 'node:path';
import { checkSecrets, type ConfigIssue, formatIssue, loadConfig } from '@peregrine/config';

export interface ValidateOptions {
  /** Also check that every referenced secret is set in the environment. */
  secretsFromEnv?: boolean;
  /** Fail on warnings as well as errors. */
  strict?: boolean;
  json?: boolean;
}

export interface ValidateOutcome {
  ok: boolean;
  output: string;
}

/** Validates a configuration repository and renders the result for a terminal or as JSON. */
export async function validateCommand(
  dir: string,
  options: ValidateOptions,
  env: Record<string, string | undefined> = process.env,
): Promise<ValidateOutcome> {
  const root = resolve(dir);
  const { config, issues } = await loadConfig(root);
  const all: ConfigIssue[] = [...issues];

  if (config && options.secretsFromEnv) {
    const available = new Set(
      Object.entries(env)
        .filter(([, value]) => value !== undefined && value !== '')
        .map(([name]) => name),
    );
    all.push(...checkSecrets(config, available));
  }

  const errorCount = all.filter((i) => i.level === 'error').length;
  const warningCount = all.length - errorCount;
  const ok = errorCount === 0 && (!options.strict || warningCount === 0);

  if (options.json) {
    const summary = config
      ? {
          projects: config.projects.map((p) => p.id),
          people: config.people.people.length,
          secrets: [...new Set(config.secrets.map((s) => s.name))].sort(),
        }
      : undefined;
    return { ok, output: JSON.stringify({ ok, issues: all, summary }, null, 2) };
  }

  const lines = all.map(formatIssue);
  if (ok && config) {
    const secrets = new Set(config.secrets.map((s) => s.name)).size;
    const skills = config.projects.reduce((sum, p) => sum + p.skills.length, 0);
    lines.push(
      `✓ Configuration is valid: ${plural(config.projects.length, 'project')}, ` +
        `${plural(config.people.people.length, 'person', 'people')}, ` +
        `${plural(skills, 'skill')}, ${plural(secrets, 'secret')} referenced` +
        (warningCount > 0 ? ` (${plural(warningCount, 'warning')})` : ''),
    );
  } else {
    lines.push(
      `✗ ${plural(errorCount, 'error')}, ${plural(warningCount, 'warning')}` +
        (options.strict && errorCount === 0 ? ' (warnings fail in --strict mode)' : ''),
    );
  }
  return { ok, output: lines.join('\n') };
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}
