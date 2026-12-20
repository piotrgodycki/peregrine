import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import type { LoadedConfig } from '@peregrine/config';
import {
  type DeliveryResult,
  deliverDueNotifications,
  type Executor,
  queueMonthlyReport,
} from '@peregrine/db';
import type { Channel, OutgoingMessage } from '@peregrine/notifications';
import { ENV, type Env } from '../config/env.js';
import { OutboxWorker } from '../jobs/outbox-worker.js';
import { DATABASE, PEREGRINE_CONFIG } from '../runtime/tokens.js';
import { createChannels } from './channels.js';

/**
 * Delivers the notification outbox in a BullMQ worker: right after an evaluation put
 * messages in it, and every minute for retries that came due. The minute run also
 * queues last month's report early in a month.
 */
@Injectable()
export class NotificationDispatcher implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Notifications');
  private worker: OutboxWorker | undefined;
  private channels = new Map<string, Channel>();

  constructor(
    @Inject(DATABASE) private readonly db: Executor,
    @Inject(PEREGRINE_CONFIG) private readonly config: LoadedConfig,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.env.JOBS_ENABLED) return;
    this.channels = createChannels(this.config, process.env, this.logger);
    this.worker = await OutboxWorker.start('notifications', this.env, this.logger, () =>
      this.deliver(),
    );
  }

  async onApplicationShutdown(): Promise<void> {
    const worker = this.worker;
    this.worker = undefined;
    await worker?.close();
    for (const channel of this.channels.values()) await channel.close?.();
  }

  async requestDelivery(): Promise<void> {
    await this.worker?.requestDelivery();
  }

  async deliver(now?: Date): Promise<DeliveryResult> {
    const month = await queueMonthlyReport(this.db, this.config, now ?? new Date());
    if (month) this.logger.log(`Monthly report for ${month} queued`);
    const result = await deliverDueNotifications(
      this.db,
      (channel, message) => this.send(channel, message),
      now ? { now: () => now } : {},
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
