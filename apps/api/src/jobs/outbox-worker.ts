import type { Logger } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import type { Env } from '../config/env.js';

const DELIVER_NOW = 'deliver-now';

/**
 * Runs an outbox delivery in a BullMQ worker, one run at a time: on request right after
 * something was queued, and every minute for retries that came due.
 */
export class OutboxWorker {
  private constructor(
    private readonly connection: Redis,
    private readonly queue: Queue,
    private readonly worker: Worker,
  ) {}

  static async start(
    name: string,
    env: Env,
    logger: Logger,
    deliver: () => Promise<unknown>,
  ): Promise<OutboxWorker> {
    const connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
    connection.on('error', (error) => {
      logger.error(`Redis: ${error.message}`);
    });
    const options = { connection, prefix: env.JOBS_PREFIX };
    const queue = new Queue(name, options);
    const worker = new Worker(name, deliver, { ...options, concurrency: 1 });
    worker.on('failed', (_job, error) => {
      logger.error(`Delivery failed: ${error.message}`);
    });
    worker.on('error', (error) => {
      logger.error(`Worker: ${error.message}`);
    });

    await queue.upsertJobScheduler(
      `${name}-delivery`,
      { every: 60_000 },
      { name: 'deliver', opts: { removeOnComplete: 100, removeOnFail: 100 } },
    );
    return new OutboxWorker(connection, queue, worker);
  }

  /** Requests made while a delivery runs get one more run after it. */
  async requestDelivery(): Promise<void> {
    await this.queue.add(
      'deliver',
      {},
      {
        deduplication: { id: DELIVER_NOW, keepLastIfActive: true },
        removeOnComplete: 100,
        removeOnFail: 100,
      },
    );
  }

  async close(): Promise<void> {
    await this.worker.close();
    await this.queue.close();
    this.connection.disconnect();
  }
}
