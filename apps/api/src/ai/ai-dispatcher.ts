import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import type { AiProvider } from '@peregrine/ai';
import type { LoadedConfig } from '@peregrine/config';
import type { Executor } from '@peregrine/db';
import { ENV, type Env } from '../config/env.js';
import { OutboxWorker } from '../jobs/outbox-worker.js';
import type { Runtime } from '../runtime/prepare.js';
import { AI_PROVIDER, DATABASE, PEREGRINE_CONFIG, RUNTIME } from '../runtime/tokens.js';
import { AnalysisRunner, type RunSummary } from './analysis-runner.js';

/**
 * Runs the queued AI analyses in a BullMQ worker: right after an evaluation queued one,
 * and every minute for retries and analyses queued from the CLI. Without a provider
 * they wait in the queue.
 */
@Injectable()
export class AiDispatcher implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('AI');
  private readonly runner: AnalysisRunner | undefined;
  private worker: OutboxWorker | undefined;

  constructor(
    @Inject(DATABASE) db: Executor,
    @Inject(PEREGRINE_CONFIG) config: LoadedConfig,
    @Inject(AI_PROVIDER) provider: AiProvider | undefined,
    @Inject(RUNTIME) runtime: Runtime,
    @Inject(ENV) private readonly env: Env,
  ) {
    this.runner = provider
      ? new AnalysisRunner({
          db,
          config,
          provider,
          env: process.env,
          logger: this.logger,
          ...(runtime.mcpFetch ? { mcpFetch: runtime.mcpFetch } : {}),
        })
      : undefined;
  }

  async onApplicationBootstrap(): Promise<void> {
    if (!this.env.JOBS_ENABLED || !this.runner) return;
    const runner = this.runner;
    this.worker = await OutboxWorker.start('ai', this.env, this.logger, () => runner.runDue());
  }

  async onApplicationShutdown(): Promise<void> {
    const worker = this.worker;
    this.worker = undefined;
    await worker?.close();
  }

  async requestDelivery(): Promise<void> {
    await this.worker?.requestDelivery();
  }

  /** Runs what is due now; tests call it directly. */
  async runDue(): Promise<RunSummary | undefined> {
    return this.runner?.runDue();
  }
}
