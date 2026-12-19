import { Module } from '@nestjs/common';
import { IncidentEvaluator } from './incident-evaluator.js';

/** Turns rule conditions into incidents. */
@Module({ providers: [IncidentEvaluator], exports: [IncidentEvaluator] })
export class IncidentsModule {}
