import { Body, Controller, Headers, HttpStatus, Inject, Logger, Post, Res } from '@nestjs/common';
import { type Executor, storeReading, verifyAgentToken } from '@peregrine/db';
import { parseReading, SUPPORTED_INGEST_VERSIONS } from '@peregrine/schema';
import type { FastifyReply } from 'fastify';
import { ENV, type Env } from '../config/env.js';
import { IncidentEvaluator } from '../incidents/incident-evaluator.js';
import { DATABASE } from '../runtime/tokens.js';
import { VulnerabilityScanner } from '../vulnerabilities/vulnerability-scanner.js';
import { IngestError } from './ingest-errors.js';
import { RateLimiter } from './rate-limiter.js';

/** How far ahead of the central service's clock an agent's clock may be. */
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

export interface IngestResponse {
  status: 'accepted' | 'duplicate';
  readingId: string;
  receivedAt: string;
  /** Problems that did not stop the reading from being stored. */
  warnings: string[];
}

const TOKEN_MESSAGES = {
  malformed: 'The token is not a Peregrine agent token.',
  unknown: 'The token is not known. Issue one with `peregrine agent token create`.',
  revoked: 'The token was revoked or rotated. Configure the agent with its new token.',
  archived: 'The server or project of this token was removed from the configuration.',
} as const;

@Controller('v1')
export class IngestController {
  private readonly logger = new Logger('Ingest');
  private readonly limiter: RateLimiter;

  constructor(
    @Inject(DATABASE) private readonly db: Executor,
    @Inject(ENV) env: Env,
    private readonly scanner: VulnerabilityScanner,
    private readonly incidents: IncidentEvaluator,
  ) {
    this.limiter = new RateLimiter(env.INGEST_RATE_LIMIT_PER_MINUTE);
  }

  /**
   * Accepts one reading from an agent. The bearer token decides which server the
   * reading belongs to; the payload cannot name another one.
   */
  @Post('ingest')
  async ingest(
    @Headers('authorization') authorization: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<IngestResponse> {
    const token = /^Bearer (\S+)$/i.exec(authorization ?? '')?.[1];
    if (!token) {
      void reply.header('WWW-Authenticate', 'Bearer');
      throw new IngestError(HttpStatus.UNAUTHORIZED, {
        error: 'missing_token',
        message: 'Send the agent token as `Authorization: Bearer <token>`.',
      });
    }
    const verified = await verifyAgentToken(this.db, token);
    if (!verified.ok) {
      void reply.header('WWW-Authenticate', 'Bearer error="invalid_token"');
      throw new IngestError(HttpStatus.UNAUTHORIZED, {
        error: 'invalid_token',
        message: TOKEN_MESSAGES[verified.reason],
      });
    }
    const { agent } = verified;

    const limit = this.limiter.take(agent.tokenId);
    if (!limit.allowed) {
      void reply.header('Retry-After', String(limit.retryAfterSeconds));
      throw new IngestError(HttpStatus.TOO_MANY_REQUESTS, {
        error: 'rate_limited',
        message: `Too many readings from ${agent.projectId}/${agent.serverId}. Retry in ${limit.retryAfterSeconds}s.`,
        retryAfterSeconds: limit.retryAfterSeconds,
      });
    }

    const parsed = parseReading(body);
    if (!parsed.ok && parsed.reason === 'unsupported-version') {
      throw new IngestError(HttpStatus.UNPROCESSABLE_ENTITY, {
        error: 'unsupported_version',
        message: `Reading version ${JSON.stringify(parsed.version ?? null)} is not supported; this central service accepts ${SUPPORTED_INGEST_VERSIONS.join(', ')}.`,
        supportedVersions: parsed.supported,
      });
    }
    if (!parsed.ok) {
      throw new IngestError(HttpStatus.UNPROCESSABLE_ENTITY, {
        error: 'invalid_reading',
        message: `The reading has ${parsed.issues.length} invalid field(s).`,
        issues: parsed.issues,
      });
    }
    const { reading } = parsed;

    const now = new Date();
    if (new Date(reading.collectedAt).getTime() - now.getTime() > MAX_CLOCK_SKEW_MS) {
      throw new IngestError(HttpStatus.UNPROCESSABLE_ENTITY, {
        error: 'collected_in_future',
        message: `collectedAt ${reading.collectedAt} is ahead of the central service clock (${now.toISOString()}). Check the server's time synchronisation.`,
      });
    }

    const warnings: string[] = [];
    if (reading.host.hostname.toLowerCase() !== agent.hostname.toLowerCase()) {
      warnings.push(
        `host.hostname "${reading.host.hostname}" differs from "${agent.hostname}" configured for ${agent.projectId}/${agent.serverId}.`,
      );
    }

    const stored = await storeReading(this.db, agent, reading, now);
    for (const warning of warnings) this.logger.warn(warning);
    if (stored.inventory === 'updated' && stored.events > 0) this.requestScan();
    if (stored.status === 'accepted') await this.incidents.evaluate(agent.projectId, now);
    this.logger.debug(
      `${stored.status} reading ${reading.readingId} from ${agent.projectId}/${agent.serverId}`,
    );
    void reply.status(stored.status === 'accepted' ? HttpStatus.ACCEPTED : HttpStatus.OK);
    return {
      status: stored.status,
      readingId: stored.readingId,
      receivedAt: stored.receivedAt.toISOString(),
      warnings,
    };
  }

  /** The agent does not wait for Redis; the periodic scan covers a lost request. */
  private requestScan(): void {
    this.scanner.requestScan().catch((error: unknown) => {
      this.logger.error(`Could not request a vulnerability scan: ${String(error)}`);
    });
  }
}
