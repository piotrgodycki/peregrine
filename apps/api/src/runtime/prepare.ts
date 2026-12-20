import { resolve } from 'node:path';
import type { LoggerService } from '@nestjs/common';
import { formatIssue, type LoadedConfig, loadConfig } from '@peregrine/config';
import {
  type ApplyResult,
  applySync,
  connect,
  type DatabaseConnection,
  type Executor,
  formatPlan,
  migrateDatabase,
} from '@peregrine/db';
import type { AiProvider } from '@peregrine/ai';
import type { JiraClient } from '@peregrine/jira';
import type { OsvClient } from '@peregrine/vulnerabilities';
import type { Env } from '../config/env.js';

export interface Runtime {
  db: Executor;
  config: LoadedConfig;
  /** Replaces the OSV client built from `OSV_API_URL`; tests use a fake. */
  osv?: OsvClient;
  /** Replaces the Jira client built from peregrine.yaml; tests use a fake. */
  jira?: JiraClient;
  /** Replaces the AI provider built from peregrine.yaml; tests use a fake. */
  ai?: AiProvider;
  /** For tests: how the AI analysis reaches MCP servers. */
  mcpFetch?: typeof fetch;
}

export class InvalidConfigurationError extends Error {
  constructor(details: string) {
    super(`The configuration repository is invalid:\n${details}`);
    this.name = 'InvalidConfigurationError';
  }
}

/** Loads the configuration repository and refuses to continue when it has errors. */
export async function loadValidConfig(dir: string, logger: LoggerService): Promise<LoadedConfig> {
  const { config, issues } = await loadConfig(resolve(dir));
  for (const issue of issues.filter((i) => i.level === 'warning')) {
    logger.warn(formatIssue(issue), 'Config');
  }
  if (!config) {
    throw new InvalidConfigurationError(
      issues
        .filter((i) => i.level === 'error')
        .map(formatIssue)
        .join('\n'),
    );
  }
  return config;
}

/** Brings the database in line with the configuration and logs what changed. */
export async function syncConfig(
  db: Executor,
  config: LoadedConfig,
  commit: string | undefined,
  logger: LoggerService,
): Promise<ApplyResult> {
  const result = await applySync(db, config, commit ? { commit } : {});
  if (result.changes.length === 0) {
    logger.log('Configuration unchanged', 'Config');
  } else {
    logger.log(
      `Applied configuration${commit ? ` ${commit}` : ''}:\n${formatPlan(result.changes)}`,
      'Config',
    );
  }
  return result;
}

/**
 * Everything that must succeed before the API accepts requests: database migrations,
 * a valid configuration and the configuration sync.
 */
export async function prepareRuntime(
  env: Env,
  logger: LoggerService,
): Promise<Runtime & { connection: DatabaseConnection }> {
  const config = await loadValidConfig(env.CONFIG_DIR, logger);
  const connection = connect(env.DATABASE_URL);
  try {
    await migrateDatabase(connection.db);
    await syncConfig(connection.db, config, env.CONFIG_COMMIT, logger);
  } catch (error) {
    await connection.close();
    throw error;
  }
  return { db: connection.db, config, connection };
}
