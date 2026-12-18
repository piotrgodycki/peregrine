import type { ReadingV1Input } from '@peregrine/schema';
import type { Random } from './random.js';

export const SCENARIOS = ['healthy', 'degraded', 'outage', 'vulnerable'] as const;
/**
 * - `healthy`: everything runs, normal load;
 * - `degraded`: high load, slow checks, bursts of errors, platform-specific trouble
 *   (blocked AEM replication queue, overdue WP-Cron);
 * - `outage`: the application process is down and its checks fail;
 * - `vulnerable`: healthy, but with component versions that have published advisories.
 */
export type Scenario = (typeof SCENARIOS)[number];

export const PROFILES = ['node', 'aem', 'wordpress'] as const;
export type ProfileName = (typeof PROFILES)[number];

export interface ProfileContext {
  hostname: string;
  scenario: Scenario;
  /** Number of the reading in this run, from 0. */
  tick: number;
  /** Seconds between readings, used to advance uptime and counters. */
  intervalSeconds: number;
  now: Date;
  random: Random;
}

/** The parts of a reading that depend on the platform. */
export type ProfileReading = Omit<
  ReadingV1Input,
  'version' | 'readingId' | 'collectedAt' | 'agent'
>;

export interface Profile {
  name: ProfileName;
  /** Hostname from examples/config, so the simulator works with the example out of the box. */
  defaultHostname: string;
  generate(ctx: ProfileContext): ProfileReading;
}
