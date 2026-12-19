import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { type LoadedConfig, silenceThresholdSeconds } from '@peregrine/config';
import { detectSilentAgents, type Executor, type SilentServer } from '@peregrine/db';
import { ENV, type Env } from '../config/env.js';
import { IncidentEvaluator } from '../incidents/incident-evaluator.js';
import { DATABASE, PEREGRINE_CONFIG } from '../runtime/tokens.js';

/** Looks for agents that stopped reporting, every `AGENT_SILENCE_CHECK_SECONDS`. */
@Injectable()
export class SilenceMonitor implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Silence');
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<unknown> = Promise.resolve();

  constructor(
    @Inject(DATABASE) private readonly db: Executor,
    @Inject(PEREGRINE_CONFIG) private readonly config: LoadedConfig,
    @Inject(ENV) private readonly env: Env,
    private readonly incidents: IncidentEvaluator,
  ) {}

  onApplicationBootstrap(): void {
    const seconds = this.env.AGENT_SILENCE_CHECK_SECONDS;
    if (seconds === 0) return;
    this.timer = setInterval(() => {
      this.running = this.check().catch((error: unknown) => {
        this.logger.error(`Silence check failed: ${String(error)}`);
      });
    }, seconds * 1000);
    // The check must not keep the process alive on its own.
    this.timer.unref();
  }

  async onApplicationShutdown(): Promise<void> {
    clearInterval(this.timer);
    await this.running;
  }

  async check(now: Date = new Date()): Promise<SilentServer[]> {
    const silent = await detectSilentAgents(
      this.db,
      (projectId) => this.thresholdFor(projectId),
      now,
    );
    for (const server of silent) {
      this.logger.warn(`Agent of ${server.projectId}/${server.serverId} went silent`);
    }
    for (const projectId of new Set(silent.map((s) => s.projectId))) {
      await this.incidents.evaluate(projectId, now);
    }
    return silent;
  }

  /** Projects removed from the configuration are archived and skipped by the query. */
  private thresholdFor(projectId: string): number {
    return this.config.projects.some((p) => p.id === projectId)
      ? silenceThresholdSeconds(this.config, projectId)
      : Number.POSITIVE_INFINITY;
  }
}
