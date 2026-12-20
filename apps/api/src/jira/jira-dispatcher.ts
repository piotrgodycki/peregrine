import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { deliverDueJiraActions, type Executor, type JiraDeliveryResult } from '@peregrine/db';
import type { JiraClient } from '@peregrine/jira';
import { ENV, type Env } from '../config/env.js';
import { OutboxWorker } from '../jobs/outbox-worker.js';
import { DATABASE, JIRA_CLIENT } from '../runtime/tokens.js';

/**
 * Makes the queued Jira calls in a BullMQ worker: right after an evaluation queued them,
 * and every minute for retries that came due. Without Jira the calls wait in the outbox.
 */
@Injectable()
export class JiraDispatcher implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Jira');
  private worker: OutboxWorker | undefined;

  constructor(
    @Inject(DATABASE) private readonly db: Executor,
    @Inject(JIRA_CLIENT) private readonly jira: JiraClient | undefined,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.env.JOBS_ENABLED || !this.jira) return;
    const jira = this.jira;
    this.worker = await OutboxWorker.start('jira', this.env, this.logger, () => this.deliver(jira));
  }

  async onApplicationShutdown(): Promise<void> {
    const worker = this.worker;
    this.worker = undefined;
    await worker?.close();
  }

  async requestDelivery(): Promise<void> {
    await this.worker?.requestDelivery();
  }

  async deliver(jira: JiraClient): Promise<JiraDeliveryResult> {
    const result = await deliverDueJiraActions(this.db, jira);
    if (result.done + result.failed + result.retrying > 0) {
      this.logger.log(
        `Jira: ${result.done} done, ${result.retrying} to retry, ${result.failed} failed`,
      );
    }
    return result;
  }
}
