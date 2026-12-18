import { INGEST_FORMAT_VERSION, type ReadingV1Input } from '@peregrine/schema';
import { type Profile, type ProfileName, type Scenario } from './profile.js';
import { aemProfile } from './profiles/aem.js';
import { nodeProfile } from './profiles/node.js';
import { wordpressProfile } from './profiles/wordpress.js';
import { Random } from './random.js';

export const SIMULATOR_NAME = 'peregrine-simulator';
export const SIMULATOR_VERSION = '0.0.0';

export const profiles: Record<ProfileName, Profile> = {
  node: nodeProfile,
  aem: aemProfile,
  wordpress: wordpressProfile,
};

export interface SimulationOptions {
  profile: ProfileName;
  scenario: Scenario;
  hostname?: string;
  intervalSeconds: number;
  /** Same seed, same readings (ids included). */
  seed: number;
}

/** Produces the readings of one simulated server, one per call. */
export class Simulation {
  private tick = 0;
  private readonly random: Random;
  private readonly profile: Profile;

  constructor(private readonly options: SimulationOptions) {
    this.random = new Random(options.seed);
    this.profile = profiles[options.profile];
  }

  next(now: Date = new Date()): ReadingV1Input {
    const tick = this.tick++;
    const readingId = this.random.uuid();
    const body = this.profile.generate({
      hostname: this.options.hostname ?? this.profile.defaultHostname,
      scenario: this.options.scenario,
      tick,
      intervalSeconds: this.options.intervalSeconds,
      now,
      random: this.random,
    });
    return {
      version: INGEST_FORMAT_VERSION,
      readingId,
      collectedAt: now.toISOString(),
      agent: { name: SIMULATOR_NAME, version: SIMULATOR_VERSION },
      ...body,
    };
  }
}
