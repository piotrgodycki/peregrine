import { Module } from '@nestjs/common';
import { IncidentsModule } from '../incidents/incidents.module.js';
import { VulnerabilitiesModule } from '../vulnerabilities/vulnerabilities.module.js';
import { IngestController } from './ingest.controller.js';

/** Receives readings from agents: `POST /v1/ingest`. */
@Module({ imports: [IncidentsModule, VulnerabilitiesModule], controllers: [IngestController] })
export class IngestModule {}
