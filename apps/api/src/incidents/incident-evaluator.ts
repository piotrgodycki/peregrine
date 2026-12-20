import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import type { LoadedConfig } from '@peregrine/config';
import { type EvaluationSummary, evaluateProject, type Executor } from '@peregrine/db';
import { AiDispatcher } from '../ai/ai-dispatcher.js';
import { JiraDispatcher } from '../jira/jira-dispatcher.js';
import { NotificationDispatcher } from '../notifications/notification-dispatcher.js';
import { DATABASE, PEREGRINE_CONFIG } from '../runtime/tokens.js';

/**
 * Evaluates rules whenever what they look at changes: a reading arrived, an agent went
 * silent, a scan changed findings. Evaluating a project twice changes nothing, so callers
 * do not need to know whether it is needed.
 */
@Injectable()
export class IncidentEvaluator implements OnApplicationBootstrap {
  private readonly logger = new Logger('Incidents');

  constructor(
    @Inject(DATABASE) private readonly db: Executor,
    @Inject(PEREGRINE_CONFIG) private readonly config: LoadedConfig,
    private readonly notifications: NotificationDispatcher,
    private readonly jira: JiraDispatcher,
    private readonly ai: AiDispatcher,
  ) {}

  /** The configuration may have changed rules since the last start. */
  async onApplicationBootstrap(): Promise<void> {
    await this.evaluateAll();
  }

  async evaluateAll(now: Date = new Date()): Promise<void> {
    for (const project of this.config.projects) {
      await this.evaluate(project.id, now);
    }
  }

  /** Never throws: a failed evaluation must not fail the reading or job that asked for it. */
  async evaluate(
    projectId: string,
    now: Date = new Date(),
  ): Promise<EvaluationSummary | undefined> {
    try {
      const summary = await evaluateProject(this.db, this.config, projectId, now);
      const changed = summary.opened + summary.reopened + summary.resolved;
      if (changed > 0) {
        this.logger.log(
          `${projectId}: ${summary.opened} opened, ${summary.reopened} reopened, ${summary.resolved} resolved`,
        );
      }
      if (summary.notifications > 0) this.request('notification', this.notifications);
      if (summary.jiraActions > 0) this.request('Jira', this.jira);
      if (summary.aiAnalyses > 0) this.request('AI analysis', this.ai);
      return summary;
    } catch (error) {
      this.logger.error(`Evaluating rules of ${projectId} failed: ${String(error)}`);
      return undefined;
    }
  }

  /** The minute schedule delivers what a lost request leaves behind. */
  private request(what: string, outbox: { requestDelivery(): Promise<void> }): void {
    outbox.requestDelivery().catch((error: unknown) => {
      this.logger.error(`Could not request ${what} delivery: ${String(error)}`);
    });
  }
}
