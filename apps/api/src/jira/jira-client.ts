import type { LoggerService } from '@nestjs/common';
import type { LoadedConfig } from '@peregrine/config';
import { createJiraClient, type JiraClient } from '@peregrine/jira';
import { resolveSecret } from '../runtime/secrets.js';

/**
 * The Jira client for `integrations.jira` in peregrine.yaml. Undefined without Jira, or
 * when its API token is missing from the environment, which is logged.
 */
export function jiraClientFor(
  config: LoadedConfig,
  env: Record<string, string | undefined>,
  logger: LoggerService,
): JiraClient | undefined {
  const jira = config.peregrine.integrations.jira;
  if (!jira) return undefined;
  const apiToken = resolveSecret(jira.apiToken, env);
  if (!apiToken) {
    logger.warn(`Jira is off: ${jira.apiToken} is not set in the environment`, 'Jira');
    return undefined;
  }
  return createJiraClient({ url: jira.url, user: jira.user, apiToken });
}
