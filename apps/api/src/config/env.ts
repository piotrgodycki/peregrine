import { duration, durationSeconds } from '@peregrine/schema';
import { z } from 'zod';

/** A duration such as `30m` or `6h`, read as seconds. */
const seconds = duration.transform(durationSeconds);

/** Plain HTTP is only for development; AI apps refuse to connect over it. */
const publicUrl = z
  .url({ protocol: /^https?$/ })
  .refine((value) => {
    const url = new URL(value);
    return (
      url.protocol === 'https:' || url.hostname === 'localhost' || url.hostname === '127.0.0.1'
    );
  }, 'must use https')
  .refine((value) => {
    const url = new URL(value);
    return url.href === `${url.origin}/`;
  }, 'must be only the scheme and host, such as https://peregrine.example.com')
  .transform((value) => new URL(value).origin);

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  /**
   * Address people and AI apps reach this service at. Turns on signing in to the MCP
   * server from Claude, ChatGPT and other apps; without it only person tokens work.
   */
  PUBLIC_URL: publicUrl.optional(),
  /** Addresses more AI apps may return to after signing in, separated by commas. */
  OAUTH_REDIRECT_URIS: z
    .string()
    .default('')
    .transform((value) => value.split(/[\s,]+/).filter(Boolean))
    .pipe(z.array(z.url())),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'log', 'debug', 'verbose']).default('log'),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  /** Path to the configuration repository checkout (projects, people, rules). */
  CONFIG_DIR: z.string().min(1),
  /** Commit of the configuration being deployed, recorded with each sync. */
  CONFIG_COMMIT: z.string().min(1).optional(),
  /** Readings one agent token may send per minute; agents send one a minute by default. */
  INGEST_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(10),
  /** How often to look for agents that went silent, in seconds; 0 turns the check off. */
  AGENT_SILENCE_CHECK_SECONDS: z.coerce.number().int().min(0).default(60),
  /** Runs background jobs (vulnerability scans) through BullMQ on REDIS_URL. */
  JOBS_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  /** Prefix of the BullMQ keys in Redis, so several installations can share one Redis. */
  JOBS_PREFIX: z.string().min(1).default('peregrine'),
  /** How often every component is checked against OSV, e.g. 6h. */
  VULN_SCAN_INTERVAL: seconds.prefault('6h'),
  /** How long after a changed inventory the scan starts; readings in between share one scan. */
  VULN_SCAN_DELAY: seconds.prefault('30s'),
  /** How long OSV's answer for one package version is reused, e.g. 12h. */
  VULN_CACHE_TTL: seconds.prefault('12h'),
  OSV_API_URL: z.url().default('https://api.osv.dev/'),
  /** Largest request body accepted, in bytes. A reading with every npm package of a large app fits in 5 MB. */
  INGEST_MAX_BODY_BYTES: z.coerce
    .number()
    .int()
    .min(1024)
    .default(5 * 1024 * 1024),
});

export type Env = z.infer<typeof envSchema>;

/** Injection token for the validated environment. */
export const ENV = Symbol('ENV');

export class InvalidEnvironmentError extends Error {
  constructor(readonly issues: string[]) {
    super(`Invalid environment configuration:\n${issues.map((i) => `  - ${i}`).join('\n')}`);
    this.name = 'InvalidEnvironmentError';
  }
}

/**
 * Validates process environment variables at startup. The service refuses to start
 * with a missing or malformed variable instead of failing later at first use.
 */
export function loadEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new InvalidEnvironmentError(
      result.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`),
    );
  }
  return result.data;
}
