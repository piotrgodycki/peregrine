import { CONFIG_FORMAT_VERSION } from '@peregrine/schema';
import { Command } from 'commander';
import { planCommand } from './commands/plan.js';
import { validateCommand } from './commands/validate.js';

export const CLI_VERSION = '0.0.0';

/** Builds the `peregrine` command. */
export function buildProgram(): Command {
  const program = new Command('peregrine')
    .description('Validate, plan and inspect Peregrine configuration.')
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

  return program;
}
