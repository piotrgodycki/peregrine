import {
  Controller,
  Headers,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Logger,
  Post,
  type RawBodyRequest,
  Req,
} from '@nestjs/common';
import type { LoadedConfig } from '@peregrine/config';
import { applyJiraIssueEvent, type Executor, type JiraEventOutcome } from '@peregrine/db';
import { parseJiraIssueEvent, verifyJiraSignature } from '@peregrine/jira';
import type { FastifyRequest } from 'fastify';
import { IncidentEvaluator } from '../incidents/incident-evaluator.js';
import { DATABASE, PEREGRINE_CONFIG } from '../runtime/tokens.js';
import { resolveSecret } from '../runtime/secrets.js';

export interface JiraWebhookResponse {
  status: 'accepted' | 'ignored';
  change?: JiraEventOutcome['change'];
}

@Controller('v1/integrations/jira')
export class JiraWebhookController {
  private readonly logger = new Logger('Jira');

  constructor(
    @Inject(DATABASE) private readonly db: Executor,
    @Inject(PEREGRINE_CONFIG) private readonly config: LoadedConfig,
    private readonly incidents: IncidentEvaluator,
  ) {}

  /**
   * Receives issue events from a Jira webhook with a secret. An issue moved to done
   * reports a fix, which the next reading confirms or refutes.
   */
  @Post('webhook')
  @HttpCode(HttpStatus.ACCEPTED)
  async receive(
    @Req() request: RawBodyRequest<FastifyRequest>,
    @Headers('x-hub-signature') signature: string | undefined,
  ): Promise<JiraWebhookResponse> {
    const configured = this.config.peregrine.integrations.jira?.webhookSecret;
    const secret = configured ? resolveSecret(configured, process.env) : undefined;
    if (!secret) {
      throw new HttpException(
        {
          error: 'jira_webhook_off',
          message: 'Jira webhooks are off: set integrations.jira.webhookSecret in peregrine.yaml.',
        },
        HttpStatus.NOT_FOUND,
      );
    }
    if (!request.rawBody || !verifyJiraSignature(request.rawBody, signature, secret)) {
      throw new HttpException(
        {
          error: 'invalid_signature',
          message: 'X-Hub-Signature does not match the webhook secret.',
        },
        HttpStatus.UNAUTHORIZED,
      );
    }

    const event = parseJiraIssueEvent(request.body);
    if (!event) return { status: 'ignored' };
    const now = new Date();
    const outcome = await applyJiraIssueEvent(this.db, event, now);
    if (!outcome) return { status: 'ignored' };
    if (outcome.change !== 'none') {
      this.logger.log(`${event.issueKey}: ${outcome.change} for incident ${outcome.incidentId}`);
      await this.incidents.evaluate(outcome.projectId, now);
    }
    return { status: 'accepted', change: outcome.change };
  }
}
