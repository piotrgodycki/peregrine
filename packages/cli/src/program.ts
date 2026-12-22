import { CONFIG_FORMAT_VERSION } from '@peregrine/schema';
import { Command } from 'commander';
import {
  tokenCreateCommand,
  tokenListCommand,
  tokenRevokeCommand,
  tokenRotateCommand,
} from './commands/agent-token.js';
import {
  eventsCommand,
  inventoryFindCommand,
  inventoryListCommand,
  inventoryServersCommand,
} from './commands/inventory.js';
import {
  incidentsAckCommand,
  incidentsAnalyzeCommand,
  incidentsListCommand,
  incidentsResolveCommand,
  incidentsShowCommand,
} from './commands/incidents.js';
import { aiUsageCommand } from './commands/ai.js';
import { devSetupCommand } from './commands/dev-setup.js';
import { reportCommand } from './commands/report.js';
import {
  personTokenCreateCommand,
  personTokenListCommand,
  personTokenRevokeCommand,
} from './commands/person-token.js';
import { jiraListCommand } from './commands/jira.js';
import { notificationsListCommand } from './commands/notifications.js';
import { planCommand } from './commands/plan.js';
import { validateCommand } from './commands/validate.js';
import {
  vulnerabilitiesListCommand,
  vulnerabilitiesScanCommand,
} from './commands/vulnerabilities.js';

export const CLI_VERSION = '0.0.0';

/** Builds the `peregrine` command. */
export function buildProgram(): Command {
  const program = new Command('peregrine')
    .description(
      'Validate and plan Peregrine configuration, manage agent tokens, query the inventory, vulnerabilities, incidents, notifications, Jira calls and AI analyses.',
    )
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

  program
    .command('dev')
    .description('Set up a developer machine.')
    .command('setup')
    .description(
      "Write .mcp.json for Claude Code with Peregrine's MCP server and the project's MCP servers.",
    )
    .argument('<project>', 'project id')
    .option('--config <dir>', 'configuration repository root', '.')
    .option('--url <url>', 'central service URL (default: $PEREGRINE_URL)')
    .option('--out <file>', 'file to write; servers under other names are kept', '.mcp.json')
    .option('--skills', "also copy the project's skills to .claude/skills next to the file")
    .action(
      async (
        project: string,
        options: { config: string; url?: string; out: string; skills?: boolean },
      ) => {
        const { ok, output } = await devSetupCommand(project, options);
        program.configureOutput().writeOut?.(`${output}\n`);
        if (!ok) process.exitCode = 1;
      },
    );

  const personToken = program
    .command('person')
    .description('Work with the people from people.yaml.')
    .command('token')
    .description('Issue, list and revoke the tokens people sign in with.');

  personToken
    .command('create')
    .description('Issue a token for a person in the deployed configuration. Shown only once.')
    .argument('<person>', 'person id from people.yaml')
    .option(...dbOption)
    .option('--json', 'print the result as JSON')
    .action(async (person: string, options: { databaseUrl?: string; json?: boolean }) => {
      report(await personTokenCreateCommand(person, options));
    });

  personToken
    .command('list')
    .description('List person tokens by prefix. The tokens themselves are never stored.')
    .argument('[person]', 'only tokens of this person')
    .option('--all', 'include revoked tokens')
    .option(...dbOption)
    .option('--json', 'print the result as JSON')
    .action(
      async (
        person: string | undefined,
        options: { all?: boolean; databaseUrl?: string; json?: boolean },
      ) => {
        report(await personTokenListCommand(person, options));
      },
    );

  personToken
    .command('revoke')
    .description('Revoke a person token at once, with the AI apps connected with it.')
    .argument('<token>', 'token id or prefix (from `peregrine person token list`)')
    .option(...dbOption)
    .option('--json', 'print the result as JSON')
    .action(async (id: string, options: { databaseUrl?: string; json?: boolean }) => {
      report(await personTokenRevokeCommand(id, options));
    });

  const inventory = program
    .command('inventory')
    .description('Query what runs where, from the newest reading of each server.');

  inventory
    .command('list')
    .description('List the components and runtimes of servers.')
    .argument('[project]', 'only this project')
    .option('--server <server>', 'only this server')
    .option('--ecosystem <ecosystem>', 'only this ecosystem, e.g. npm, maven or runtime')
    .option(...dbOption)
    .option('--json', 'print the result as JSON')
    .action(
      async (
        project: string | undefined,
        options: { server?: string; ecosystem?: string; databaseUrl?: string; json?: boolean },
      ) => {
        report(await inventoryListCommand(project, options));
      },
    );

  inventory
    .command('find')
    .description('Show where a component runs, e.g. `find next --below 15.2.0`.')
    .argument('<name>', 'package name or PURL without version, e.g. pkg:npm/next')
    .option('--below <version>', 'only versions lower than this')
    .option('--at-least <version>', 'only versions equal to or higher than this')
    .option('--ecosystem <ecosystem>', 'only this ecosystem')
    .option(...dbOption)
    .option('--json', 'print the result as JSON')
    .action(
      async (
        name: string,
        options: {
          below?: string;
          atLeast?: string;
          ecosystem?: string;
          databaseUrl?: string;
          json?: boolean;
        },
      ) => {
        report(await inventoryFindCommand(name, options));
      },
    );

  inventory
    .command('servers')
    .description('Show which servers report, which went silent and which never reported.')
    .argument('[project]', 'only this project')
    .option(...dbOption)
    .option('--json', 'print the result as JSON')
    .action(
      async (project: string | undefined, options: { databaseUrl?: string; json?: boolean }) => {
        report(await inventoryServersCommand(project, options));
      },
    );

  program
    .command('events')
    .description('List events from readings, newest first.')
    .argument('[project]', 'only this project')
    .option('--server <server>', 'only this server')
    .option('--type <type...>', 'only these types, e.g. component.version_changed agent.silent')
    .option('--since <duration>', 'only events from the last 30m, 24h, 7d…')
    .option('--limit <n>', 'at most this many events', '50')
    .option(...dbOption)
    .option('--json', 'print the result as JSON')
    .action(
      async (
        project: string | undefined,
        options: {
          server?: string;
          type?: string[];
          since?: string;
          limit?: string;
          databaseUrl?: string;
          json?: boolean;
        },
      ) => {
        report(await eventsCommand(project, options));
      },
    );

  const incidents = program
    .command('incidents')
    .description('Problems found by the rules, one per project, rule and subject.');

  incidents
    .command('list')
    .description('List incidents, most severe and most recent first.')
    .argument('[project]', 'only this project')
    .option(
      '--status <status...>',
      'open, acknowledged, resolved or all (default: open acknowledged)',
    )
    .option('--limit <n>', 'at most this many incidents', '50')
    .option(...dbOption)
    .option('--json', 'print the result as JSON')
    .action(
      async (
        project: string | undefined,
        options: { status?: string[]; limit?: string; databaseUrl?: string; json?: boolean },
      ) => {
        report(await incidentsListCommand(project, options));
      },
    );

  incidents
    .command('show')
    .description('Show an incident with its details and timeline.')
    .argument('<id>', 'incident number')
    .option(...dbOption)
    .option('--json', 'print the result as JSON')
    .action(async (id: string, options: { databaseUrl?: string; json?: boolean }) => {
      report(await incidentsShowCommand(id, options));
    });

  incidents
    .command('ack')
    .description('Say that someone is looking into an incident.')
    .argument('<id>', 'incident number')
    .requiredOption('--by <person>', 'person id from people.yaml')
    .option(...dbOption)
    .action(async (id: string, options: { by: string; databaseUrl?: string }) => {
      report(await incidentsAckCommand(id, options));
    });

  incidents
    .command('resolve')
    .description('Resolve an incident by hand; it reopens if its rule still sees the problem.')
    .argument('<id>', 'incident number')
    .requiredOption('--by <person>', 'person id from people.yaml')
    .option('--note <text>', 'what was done')
    .option(...dbOption)
    .action(async (id: string, options: { by: string; note?: string; databaseUrl?: string }) => {
      report(await incidentsResolveCommand(id, options));
    });

  incidents
    .command('analyze')
    .description('Queue an AI analysis of an incident, whatever its severity.')
    .argument('<id>', 'incident number')
    .option(...dbOption)
    .action(async (id: string, options: { databaseUrl?: string }) => {
      report(await incidentsAnalyzeCommand(id, options));
    });

  program
    .command('report')
    .description("Print a month's report: incidents, reaction times, outdated versions and costs.")
    .argument('[month]', 'YYYY-MM (default: last month)')
    .option('--config <dir>', 'configuration repository root (default: $CONFIG_DIR or .)')
    .option(...dbOption)
    .option('--json', 'print the report data as JSON')
    .action(
      async (
        month: string | undefined,
        options: { config?: string; databaseUrl?: string; json?: boolean },
      ) => {
        report(await reportCommand(month, options));
      },
    );

  const ai = program.command('ai').description('AI analysis of incidents.');

  ai.command('usage')
    .description('AI analyses and their cost by month, newest first.')
    .option('--months <n>', 'this many months', '6')
    .option(...dbOption)
    .option('--json', 'print the result as JSON')
    .action(async (options: { months?: string; databaseUrl?: string; json?: boolean }) => {
      report(await aiUsageCommand(options));
    });

  program
    .command('notifications')
    .description('Messages about incidents in the outbox: pending, sent or failed, newest first.')
    .option('--status <status...>', 'only pending, sent or failed')
    .option('--incident <id>', 'only about this incident')
    .option('--limit <n>', 'at most this many messages', '50')
    .option(...dbOption)
    .option('--json', 'print the result as JSON')
    .action(
      async (options: {
        status?: string[];
        incident?: string;
        limit?: string;
        databaseUrl?: string;
        json?: boolean;
      }) => {
        report(await notificationsListCommand(options));
      },
    );

  program
    .command('jira')
    .description('Jira calls about incidents in the outbox: pending, done or failed, newest first.')
    .option('--status <status...>', 'only pending, done or failed')
    .option('--incident <id>', 'only about this incident')
    .option('--limit <n>', 'at most this many calls', '50')
    .option(...dbOption)
    .option('--json', 'print the result as JSON')
    .action(
      async (options: {
        status?: string[];
        incident?: string;
        limit?: string;
        databaseUrl?: string;
        json?: boolean;
      }) => {
        report(await jiraListCommand(options));
      },
    );

  const vulnerabilities = program
    .command('vulnerabilities')
    .description('Known vulnerabilities in the inventory, from OSV (GitHub Advisories included).');

  vulnerabilities
    .command('list')
    .description('List open findings, most severe first.')
    .argument('[project]', 'only this project')
    .option('--severity <level>', 'only this severity or higher: critical, high, medium or low')
    .option(...dbOption)
    .option('--json', 'print the result as JSON')
    .action(
      async (
        project: string | undefined,
        options: { severity?: string; databaseUrl?: string; json?: boolean },
      ) => {
        report(await vulnerabilitiesListCommand(project, options));
      },
    );

  vulnerabilities
    .command('scan')
    .description('Check the whole inventory against OSV now, as the scheduled job does.')
    .option('--osv-url <url>', 'OSV API (default: $OSV_API_URL or https://api.osv.dev/)')
    .option('--cache-ttl <duration>', 'reuse answers checked within this time, e.g. 12h')
    .option(...dbOption)
    .option('--json', 'print the summary as JSON')
    .action(
      async (options: {
        osvUrl?: string;
        cacheTtl?: string;
        databaseUrl?: string;
        json?: boolean;
      }) => {
        report(await vulnerabilitiesScanCommand(options));
      },
    );

  return program;
}
