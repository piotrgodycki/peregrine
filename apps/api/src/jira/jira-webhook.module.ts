import { Module } from '@nestjs/common';
import { IncidentsModule } from '../incidents/incidents.module.js';
import { JiraWebhookController } from './jira-webhook.controller.js';

/** Receives Jira webhooks: `POST /v1/integrations/jira/webhook`. */
@Module({ imports: [IncidentsModule], controllers: [JiraWebhookController] })
export class JiraWebhookModule {}
