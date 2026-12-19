import { Command, Option } from 'commander';
import { sendReading } from './client.js';
import { Simulation, SIMULATOR_VERSION } from './generate.js';
import { PROFILES, type ProfileName, SCENARIOS, type Scenario } from './profile.js';

export interface SimulatorRunOptions {
  profile: ProfileName;
  scenario: Scenario;
  hostname?: string;
  url: string;
  token?: string;
  interval: string;
  count: string;
  seed?: string;
  dryRun?: boolean;
  backfill?: boolean;
}

export interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
  sleep: (ms: number) => Promise<void>;
  fetch: typeof fetch;
  now: () => Date;
}

function parseInterval(value: string): number | undefined {
  const match = /^([1-9][0-9]*)(s|m)$/.exec(value);
  if (!match) return undefined;
  return Number(match[1]) * (match[2] === 'm' ? 60 : 1);
}

/** Runs the simulator; returns the process exit code. */
export async function runSimulator(
  options: SimulatorRunOptions,
  env: Record<string, string | undefined>,
  io: Io,
): Promise<number> {
  const intervalSeconds = parseInterval(options.interval);
  if (intervalSeconds === undefined) {
    io.err('✗ --interval must look like 30s or 5m.');
    return 1;
  }
  const count = Number(options.count);
  if (!Number.isInteger(count) || count < 0) {
    io.err('✗ --count must be a whole number (0 runs until stopped).');
    return 1;
  }
  if (options.backfill && count === 0) {
    io.err('✗ --backfill needs a --count of readings to send.');
    return 1;
  }
  const token = options.token ?? env.PEREGRINE_TOKEN;
  if (!options.dryRun && !token) {
    io.err(
      '✗ Pass --token or set PEREGRINE_TOKEN (issue one with `peregrine agent token create`).',
    );
    return 1;
  }
  const seed =
    options.seed === undefined ? Math.floor(Math.random() * 2 ** 31) : Number(options.seed);

  const simulation = new Simulation({
    profile: options.profile,
    scenario: options.scenario,
    ...(options.hostname ? { hostname: options.hostname } : {}),
    intervalSeconds,
    seed,
  });

  // A backfill dates the readings `--interval` apart, ending now, and sends them at once.
  const start = io.now().getTime() - (options.backfill ? (count - 1) * intervalSeconds * 1000 : 0);
  for (let sent = 0; count === 0 || sent < count; sent++) {
    if (sent > 0 && !options.backfill) await io.sleep(intervalSeconds * 1000);
    const collectedAt = options.backfill
      ? new Date(start + sent * intervalSeconds * 1000)
      : io.now();
    const reading = simulation.next(collectedAt);
    if (options.dryRun) {
      io.out(JSON.stringify(reading, null, 2));
      continue;
    }
    const result = await sendReading(reading, {
      url: options.url,
      token: token ?? '',
      fetch: io.fetch,
      sleep: io.sleep,
    });
    if (!result.ok) {
      io.err(
        `✗ Reading ${reading.readingId} was not accepted (${result.status ?? 'no response'}):\n${result.error}`,
      );
      if (!result.retryable) return 1;
      continue;
    }
    io.out(
      `✓ ${result.body.status} ${reading.readingId} (${options.profile}, ${options.scenario}, ${reading.components?.length ?? 0} components)`,
    );
    for (const warning of result.body.warnings ?? []) io.err(`! ${warning}`);
  }
  return 0;
}

export function buildProgram(env: Record<string, string | undefined>, io: Io): Command {
  return new Command('peregrine-simulator')
    .description(
      'Send realistic readings to a Peregrine central service, as an agent on a Node.js, AEM or WordPress server would.',
    )
    .version(SIMULATOR_VERSION, '-v, --version')
    .addOption(
      new Option('-p, --profile <profile>', 'kind of server')
        .choices(PROFILES)
        .makeOptionMandatory(),
    )
    .addOption(
      new Option('-s, --scenario <scenario>', 'what the server is going through')
        .choices(SCENARIOS)
        .default('healthy'),
    )
    .option(
      '--hostname <name>',
      'hostname to report (default: the profile’s server in examples/config)',
    )
    .option('--url <url>', 'central service URL', env.PEREGRINE_URL ?? 'http://localhost:3000')
    .option('--token <token>', 'agent token (default: $PEREGRINE_TOKEN)')
    .option('--interval <duration>', 'time between readings', '60s')
    .option('-n, --count <n>', 'readings to send; 0 runs until stopped', '1')
    .option('--seed <n>', 'seed for reproducible readings')
    .option(
      '--backfill',
      'date the readings --interval apart, ending now, and send them without waiting',
    )
    .option('--dry-run', 'print readings as JSON instead of sending them')
    .action(async (options: SimulatorRunOptions) => {
      process.exitCode = await runSimulator(options, env, io);
    });
}
