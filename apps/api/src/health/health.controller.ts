import { Controller, Get } from '@nestjs/common';
import { CONFIG_FORMAT_VERSION, INGEST_FORMAT_VERSION } from '@peregrine/schema';

export interface HealthResponse {
  status: 'ok';
  uptimeSeconds: number;
  formats: { config: number; ingest: number };
}

/**
 * Liveness probe. Readiness checks for PostgreSQL and Redis are added together
 * with the database layer.
 */
@Controller('health')
export class HealthController {
  @Get()
  check(): HealthResponse {
    return {
      status: 'ok',
      uptimeSeconds: Math.round(process.uptime()),
      formats: { config: CONFIG_FORMAT_VERSION, ingest: INGEST_FORMAT_VERSION },
    };
  }
}
