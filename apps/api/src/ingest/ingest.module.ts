import { Module } from '@nestjs/common';
import { IngestController } from './ingest.controller.js';

/** Receives readings from agents: `POST /v1/ingest`. */
@Module({ controllers: [IngestController] })
export class IngestModule {}
