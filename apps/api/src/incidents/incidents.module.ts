import { Module } from '@nestjs/common';
import { JiraModule } from '../jira/jira.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { IncidentEvaluator } from './incident-evaluator.js';

/** Turns rule conditions into incidents. */
@Module({
  imports: [NotificationsModule, JiraModule],
  providers: [IncidentEvaluator],
  exports: [IncidentEvaluator],
})
export class IncidentsModule {}
