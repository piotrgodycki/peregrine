import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import type { LoadedConfig } from '@peregrine/config';
import { type DeliveryResult, deliverDueNotifications, type Executor } from '@peregrine/db';
import type { Channel, OutgoingMessage } from '@peregrine/notifications';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { ENV, type Env } from '../config/env.js';
import { DATABASE, PEREGRINE_CONFIG } from '../runtime/tokens.js';
import { createChannels } from './channels.js';

const QUEUE = 'notifications';
const SCHEDULER = 'notification-delivery';
const DELIVER_NOW = 'deliver-now';

interface Jobs {
  connection: Redis;
  queue: Queue;
  worker: Worker;
}

/**
 * Delivers the notification outbox in a BullMQ worker: right after an evaluation put
 * messages in it, and every minute for retries that came due.
 */
@Injectable()
export class NotificationDispatcher implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Notifications');
  private jobs: Jobs | undefined;
  private channels = new Map<string, Channel>();

  constructor(
    @Inject(DATABASE) private readonly db: Executor,
    @Inject(PEREGRINE_CONFIG) private readonly config: LoadedConfig,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.env.JOBS_ENABLED) return;
    this.channels = createChannels(this.config, process.env);

    const connection = new Redis(this.env.REDIS_URL, { maxRetriesPerRequest: null });
    connection.on('error', (error) => {
      this.logger.error(`Redis: ${error.message}`);
    });
    const options = { connection, prefix: this.env.JOBS_PREFIX };
    const queue = new Queue(QUEUE, options);
    const worker = new Worker(QUEUE, () => this.deliver(), { ...options, concurrency: 1 });
    worker.on('failed', (_job, error) => {
      this.logger.error(`Notification delivery failed: ${error.message}`);
    });
    worker.on('error', (error) => {
      this.logger.error(`Notification worker: ${error.message}`);
    });
    this.jobs = { connection, queue, worker };

    await queue.upsertJobScheduler(
      SCHEDULER,
      { every: 60_000 },
      { name: 'deliver', opts: { removeOnComplete: 100, removeOnFail: 100 } },
    );
  }

  async onApplicationShutdown(): Promise<void> {
    const jobs = this.jobs;
    this.jobs = undefined;
    if (jobs) {
      await jobs.worker.close();
      await jobs.queue.close();
      jobs.connection.disconnect();
    }
    for (const channel of this.channels.values()) await channel.close?.();
  }

  /** Asks for a delivery now; requests made while one runs get one more run after it. */
  async requestDelivery(): Promise<void> {
    if (!this.jobs) return;
    await this.jobs.queue.add(
      'deliver',
      {},
      {
        deduplication: { id: DELIVER_NOW, keepLastIfActive: true },
        removeOnComplete: 100,
        removeOnFail: 100,
      },
    );
  }

  async deliver(): Promise<DeliveryResult> {
    const result = await deliverDueNotifications(this.db, (channel, message) =>
      this.send(channel, message),
    );
    if (result.sent + result.failed + result.retrying > 0) {
      this.logger.log(
        `Notifications: ${result.sent} sent, ${result.retrying} to retry, ${result.failed} failed`,
      );
    }
    return result;
  }

  private async send(name: string, message: OutgoingMessage): Promise<void> {
    const channel = this.channels.get(name);
    if (!channel) throw new Error(`channel "${name}" is not configured in peregrine.yaml`);
    await channel.send(message);
  }
}
