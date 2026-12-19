import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { IncidentEvaluator } from './incident-evaluator.js';

/** Turns rule conditions into incidents. */
@Module({
  imports: [NotificationsModule],
  providers: [IncidentEvaluator],
  exports: [IncidentEvaluator],
})
export class IncidentsModule {}
