import { CONFIG_FORMAT_VERSION } from '@peregrine/schema';
import { Command } from 'commander';
import {
  tokenCreateCommand,
  tokenListCommand,
  tokenRevokeCommand,
  tokenRotateCommand,
} from './commands/agent-token.js';
import { planCommand } from './commands/plan.js';
import { validateCommand } from './commands/validate.js';

export const CLI_VERSION = '0.0.0';

/** Builds the `peregrine` command. */
export function buildProgram(): Command {
  const program = new Command('peregrine')
    .description('Validate and plan Peregrine configuration, and manage agent tokens.')
    .version(`${CLI_VERSION} (config format v${CONFIG_FORMAT_VERSION})`, '-v, --version');

  const config = program.command('config').description('Work with a configuration repository.');

  config
    .command('validate')
    .description('Check every file of a configuration repository and the references between them.')
    .argument('[dir]', 'configuration repository root', '.')
    .option('--secrets-from-env', 'fail when a referenced secret is not set in the environment')
    .option('--strict', 'fail on warnings as well as errors')
    .option('--json', 'print the result as JSON')
    .action(
      async (
        dir: string,
        options: { secretsFromEnv?: boolean; strict?: boolean; json?: boolean },
      ) => {
        const { ok, output } = await validateCommand(dir, options);
        program.configureOutput().writeOut?.(`${output}\n`);
        if (!ok) process.exitCode = 1;
      },
    );

  config
    .command('plan')
    .description(
      'Show what deploying the configuration would change in the database. Changes nothing.',
    )
    .argument('[dir]', 'configuration repository root', '.')
    .option('--database-url <url>', 'PostgreSQL connection URL (default: $DATABASE_URL)')
    .option('--json', 'print the changes as JSON')
    .action(async (dir: string, options: { databaseUrl?: string; json?: boolean }) => {
      const { ok, output } = await planCommand(dir, options);
      program.configureOutput().writeOut?.(`${output}\n`);
      if (!ok) process.exitCode = 1;
    });

  const report = ({ ok, output }: { ok: boolean; output: string }) => {
    program.configureOutput().writeOut?.(`${output}\n`);
    if (!ok) process.exitCode = 1;
  };
  const dbOption = [
    '--database-url <url>',
    'PostgreSQL connection URL (default: $DATABASE_URL)',
  ] as const;

  const token = program
    .command('agent')
    .description('Work with the agents that send readings.')
    .command('token')
    .description('Issue, rotate, list and revoke agent tokens.');

  token
    .command('create')
    .description('Issue a token for a server in the deployed configuration. Shown only once.')
    .argument('<project>', 'project id')
    .argument('<server>', 'server id from the project')
    .option(...dbOption)
    .option('--json', 'print the result as JSON')
    .action(
      async (
        project: string,
        server: string,
        options: { databaseUrl?: string; json?: boolean },
      ) => {
        report(await tokenCreateCommand(project, server, options));
      },
    );

  token
    .command('rotate')
    .description('Issue a new token and retire the current ones after a grace period.')
    .argument('<project>', 'project id')
    .argument('<server>', 'server id from the project')
    .option(
      '--grace <duration>',
      'how long current tokens keep working (0 revokes them now)',
      '24h',
    )
    .option(...dbOption)
    .option('--json', 'print the result as JSON')
    .action(
      async (
        project: string,
        server: string,
        options: { grace: string; databaseUrl?: string; json?: boolean },
      ) => {
        report(await tokenRotateCommand(project, server, options));
      },
    );

  token
    .command('list')
    .description('List agent tokens by prefix. The tokens themselves are never stored.')
    .argument('[project]', 'only tokens of this project')
    .option('--all', 'include revoked tokens')
    .option(...dbOption)
    .option('--json', 'print the result as JSON')
    .action(
      async (
        project: string | undefined,
        options: { all?: boolean; databaseUrl?: string; json?: boolean },
      ) => {
        report(await tokenListCommand(project, options));
      },
    );

  token
    .command('revoke')
    .description('Revoke a token at once.')
    .argument('<token>', 'token id or prefix (from `peregrine agent token list`)')
    .option(...dbOption)
    .option('--json', 'print the result as JSON')
    .action(async (id: string, options: { databaseUrl?: string; json?: boolean }) => {
      report(await tokenRevokeCommand(id, options));
    });

  return program;
}
