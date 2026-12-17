import { CONFIG_FORMAT_VERSION } from '@peregrine/schema';
import { Command } from 'commander';

export const CLI_VERSION = '0.0.0';

/** Builds the `peregrine` command. Subcommands are added as their steps land. */
export function buildProgram(): Command {
  return new Command('peregrine')
    .description('Validate, plan and inspect Peregrine configuration.')
    .version(`${CLI_VERSION} (config format v${CONFIG_FORMAT_VERSION})`, '-v, --version');
}
