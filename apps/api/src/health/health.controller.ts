import { Controller, Get, HttpCode, HttpStatus, Inject, Res } from '@nestjs/common';
import type { LoadedConfig } from '@peregrine/config';
import { type Executor, schema } from '@peregrine/db';
import { CONFIG_FORMAT_VERSION, INGEST_FORMAT_VERSION } from '@peregrine/schema';
import { desc, sql } from 'drizzle-orm';
import type { FastifyReply } from 'fastify';
import { DATABASE, PEREGRINE_CONFIG } from '../runtime/tokens.js';

export interface HealthResponse {
  status: 'ok';
  uptimeSeconds: number;
  formats: { config: number; ingest: number };
}

export interface ReadinessResponse {
  status: 'ok' | 'unavailable';
  database: 'ok' | 'unreachable';
  projects: number;
  configDeployment?: { id: number; commit: string | null; appliedAt: string };
}

@Controller('health')
export class HealthController {
  constructor(
    @Inject(DATABASE) private readonly db: Executor,
    @Inject(PEREGRINE_CONFIG) private readonly config: LoadedConfig,
  ) {}

  /** Liveness: the process is running. */
  @Get()
  check(): HealthResponse {
    return {
      status: 'ok',
      uptimeSeconds: Math.round(process.uptime()),
      formats: { config: CONFIG_FORMAT_VERSION, ingest: INGEST_FORMAT_VERSION },
    };
  }

  /** Readiness: the database answers. Also shows which configuration is deployed. */
  @Get('ready')
  @HttpCode(HttpStatus.OK)
  async ready(@Res({ passthrough: true }) reply: FastifyReply): Promise<ReadinessResponse> {
    try {
      await this.db.execute(sql`select 1`);
      const [deployment] = await this.db
        .select()
        .from(schema.configDeployments)
        .orderBy(desc(schema.configDeployments.id))
        .limit(1);
      return {
        status: 'ok',
        database: 'ok',
        projects: this.config.projects.length,
        ...(deployment
          ? {
              configDeployment: {
                id: deployment.id,
                commit: deployment.commit,
                appliedAt: deployment.appliedAt.toISOString(),
              },
            }
          : {}),
      };
    } catch {
      void reply.status(HttpStatus.SERVICE_UNAVAILABLE);
      return {
        status: 'unavailable',
        database: 'unreachable',
        projects: this.config.projects.length,
      };
    }
  }
}
