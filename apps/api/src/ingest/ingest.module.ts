import { Module } from '@nestjs/common';
import { VulnerabilitiesModule } from '../vulnerabilities/vulnerabilities.module.js';
import { IngestController } from './ingest.controller.js';

/** Receives readings from agents: `POST /v1/ingest`. */
@Module({ imports: [VulnerabilitiesModule], controllers: [IngestController] })
export class IngestModule {}
