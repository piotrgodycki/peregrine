import { z } from 'zod';
import { INGEST_FORMAT_VERSION } from '../versions.js';

/*
 * The reading: one snapshot of a server that an agent sends to `POST /v1/ingest`.
 *
 * Compatibility rules for the format:
 * - every payload carries `version`; the central service accepts each version it lists
 *   in `SUPPORTED_INGEST_VERSIONS`, so agents can be upgraded after the central service;
 * - within a version, new fields are only ever optional, and unknown fields are dropped
 *   instead of rejected, so a newer agent can talk to an older central service.
 */

const nonNegativeInt = z.number().int().nonnegative();
const bytes = nonNegativeInt;
const percent = z.number().min(0).max(100);
const shortText = z.string().min(1).max(200);

const agentInfo = z.object({
  /** Agent implementation, e.g. `peregrine-agent` or `peregrine-simulator`. */
  name: shortText,
  version: z.string().min(1).max(50),
});

const disk = z.object({
  mount: shortText,
  totalBytes: bytes,
  usedBytes: bytes,
});

const hostInfo = z.object({
  hostname: z.string().min(1).max(253),
  os: z.object({
    /** `linux`, `windows` or `darwin`. */
    platform: z.enum(['linux', 'windows', 'darwin']),
    /** Distribution and version, e.g. `Ubuntu 24.04.1 LTS`. */
    name: shortText.optional(),
    kernel: shortText.optional(),
    arch: z.string().min(1).max(20).optional(),
  }),
  uptimeSeconds: nonNegativeInt,
  cpu: z.object({
    cores: z.number().int().positive(),
    /** Load averages over 1, 5 and 15 minutes. */
    load: z.tuple([z.number().nonnegative(), z.number().nonnegative(), z.number().nonnegative()]),
    usagePercent: percent.optional(),
  }),
  memory: z.object({ totalBytes: bytes, usedBytes: bytes }),
  disks: z.array(disk).max(100).default([]),
});

/** Language runtimes and servers found on the host. */
const runtime = z.object({
  name: z.enum(['node', 'java', 'php', 'nginx', 'apache-httpd', 'mysql', 'mariadb']),
  version: z.string().min(1).max(100),
  /** Distribution or vendor, e.g. `Temurin` for Java. */
  vendor: shortText.optional(),
});

/**
 * A software component in a specific version. Ecosystems follow Package URL types where
 * one exists, so that step 5 can turn each component into a PURL such as
 * `pkg:npm/next@15.1.0`.
 */
export const componentEcosystem = z.enum([
  'npm',
  'maven',
  'composer',
  /** WordPress core, plugins and themes, named by their wordpress.org slug. */
  'wordpress-core',
  'wordpress-plugin',
  'wordpress-theme',
  /** AEM itself, service packs and OSGi bundles. */
  'aem',
  'osgi',
  /** System packages (deb, rpm, apk). */
  'os',
]);

const component = z.object({
  ecosystem: componentEcosystem,
  /** Package name; scoped npm packages keep their scope, Maven uses `group:artifact`. */
  name: z.string().min(1).max(300),
  version: z.string().min(1).max(100),
  /** Application or path the component was found in, e.g. `/srv/shop`. */
  location: z.string().min(1).max(500).optional(),
  /** Whether the component is used directly by the application (not a transitive dependency). */
  direct: z.boolean().optional(),
  /** Plugins and bundles can be installed but inactive. */
  active: z.boolean().optional(),
});

const processStatus = z.object({
  /** Name the process is monitored under, e.g. `shop-web` or `aem-publish`. */
  name: shortText,
  /** Supervisor that runs it, if any. */
  manager: z.enum(['systemd', 'pm2', 'docker', 'supervisor', 'windows-service', 'none']).optional(),
  status: z.enum(['running', 'stopped', 'restarting', 'failed']),
  pid: z.number().int().positive().optional(),
  uptimeSeconds: nonNegativeInt.optional(),
  restarts: nonNegativeInt.optional(),
  cpuPercent: z.number().nonnegative().optional(),
  memoryBytes: bytes.optional(),
});

/** An HTTP check the agent ran against the application from the server itself. */
const httpCheck = z.object({
  name: shortText,
  url: z.url().max(2000),
  /** Missing when the request failed before a response (timeout, connection refused). */
  statusCode: z.number().int().min(100).max(599).optional(),
  durationMs: nonNegativeInt,
  error: z.string().max(1000).optional(),
  /** Days until the TLS certificate expires, for HTTPS checks. */
  certificateDaysLeft: z.number().int().optional(),
});

/**
 * Log lines grouped by the agent, so that a burst of the same error is sent once with a
 * count. Messages are expected to be masked by the agent; the central service masks them
 * again before AI analysis.
 */
const logGroup = z.object({
  source: shortText,
  level: z.enum(['fatal', 'error', 'warn']),
  /** Message with variable parts (ids, numbers) replaced, used to group similar lines. */
  fingerprint: z.string().min(1).max(200),
  message: z.string().min(1).max(4000),
  count: z.number().int().positive(),
  firstSeenAt: z.iso.datetime({ offset: true }),
  lastSeenAt: z.iso.datetime({ offset: true }),
});

const aemDetails = z.object({
  /** `author`, `publish` or `dispatcher`. */
  role: z.enum(['author', 'publish', 'dispatcher']),
  version: z.string().min(1).max(50).optional(),
  bundles: z
    .object({
      total: nonNegativeInt,
      active: nonNegativeInt,
      resolved: nonNegativeInt,
      installed: nonNegativeInt,
    })
    .optional(),
  replicationQueues: z
    .array(
      z.object({
        agent: shortText,
        pending: nonNegativeInt,
        blocked: z.boolean(),
        oldestItemAgeSeconds: nonNegativeInt.optional(),
      }),
    )
    .max(100)
    .default([]),
  dispatcher: z
    .object({ cacheHitRatio: z.number().min(0).max(1), invalidationsLastHour: nonNegativeInt })
    .optional(),
});

const wordpressDetails = z.object({
  version: z.string().min(1).max(50),
  multisite: z.boolean().default(false),
  /** Core, plugin and theme updates available in the WordPress dashboard. */
  updatesAvailable: z
    .object({ core: z.boolean(), plugins: nonNegativeInt, themes: nonNegativeInt })
    .optional(),
  /** Scheduled WP-Cron events that are past their run time. */
  overdueCronEvents: nonNegativeInt.optional(),
});

const nodeDetails = z.object({
  /** Node.js applications on the host, by their root directory. */
  apps: z
    .array(
      z.object({
        name: shortText,
        path: z.string().min(1).max(500),
        framework: z.enum(['nextjs', 'nestjs', 'express', 'fastify', 'other']).optional(),
        packageManager: z.enum(['npm', 'pnpm', 'yarn']).optional(),
      }),
    )
    .max(100)
    .default([]),
});

/** Version 1 of the reading. */
export const readingV1 = z.object({
  version: z.literal(1),
  /**
   * Unique id the agent gives each reading. Resending a reading with the same id (after a
   * timeout, for example) stores it only once.
   */
  readingId: z.uuid(),
  /** When the agent took the snapshot, with a time zone offset. */
  collectedAt: z.iso.datetime({ offset: true }),
  agent: agentInfo,
  host: hostInfo,
  runtimes: z.array(runtime).max(50).default([]),
  components: z.array(component).max(20_000).default([]),
  processes: z.array(processStatus).max(500).default([]),
  checks: z.array(httpCheck).max(100).default([]),
  logs: z.array(logGroup).max(500).default([]),
  /** Platform details, present when the agent detected the platform. */
  platform: z
    .object({
      aem: aemDetails.optional(),
      wordpress: wordpressDetails.optional(),
      node: nodeDetails.optional(),
    })
    .default({}),
});

export type ReadingV1 = z.output<typeof readingV1>;
/** What an agent sends; fields with defaults may be left out. */
export type ReadingV1Input = z.input<typeof readingV1>;

/** Every reading version the central service accepts, newest last. */
export const SUPPORTED_INGEST_VERSIONS = [1] as const;

/** The newest reading, which older versions are converted into on ingest. */
export type Reading = ReadingV1;

/** Accepts any supported version of the reading. */
export const reading = z.discriminatedUnion('version', [readingV1]);

/** Only the version, read first so that an unsupported version gets a clear error. */
export const readingEnvelope = z.object({ version: z.number().int() });

export interface ReadingIssue {
  /** Dotted path of the field, e.g. `host.cpu.cores`; empty for the whole payload. */
  path: string;
  message: string;
}

export type ParseReadingResult =
  | { ok: true; reading: Reading }
  | { ok: false; reason: 'unsupported-version'; version: unknown; supported: readonly number[] }
  | { ok: false; reason: 'invalid'; issues: ReadingIssue[] };

/**
 * Replaces what PostgreSQL cannot store in text and jsonb (NUL characters and unpaired
 * surrogates) with U+FFFD. Log lines can carry such bytes from any visitor's request, and
 * one of them must not make the central service refuse the whole reading.
 */
function storable(value: unknown): unknown {
  if (typeof value === 'string') {
    // With the `u` flag a surrogate matches only when it is not part of a pair.
    return value.replaceAll('\0', '\uFFFD').replace(/\p{Surrogate}/gu, '\uFFFD');
  }
  if (Array.isArray(value)) return value.map(storable);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, storable(item)]));
  }
  return value;
}

/**
 * Validates a payload from an agent. An unsupported or missing version is reported
 * separately, so the agent can tell that it needs an upgrade rather than a fix.
 */
export function parseReading(payload: unknown): ParseReadingResult {
  const envelope = readingEnvelope.safeParse(payload);
  const version = envelope.success ? envelope.data.version : undefined;
  if (!SUPPORTED_INGEST_VERSIONS.some((v) => v === version)) {
    return {
      ok: false,
      reason: 'unsupported-version',
      version: (payload as { version?: unknown } | null)?.version,
      supported: SUPPORTED_INGEST_VERSIONS,
    };
  }
  const result = reading.safeParse(storable(payload));
  if (!result.success) {
    return {
      ok: false,
      reason: 'invalid',
      issues: result.error.issues.map((issue) => ({
        path: issue.path.map(String).join('.'),
        message: issue.message,
      })),
    };
  }
  return { ok: true, reading: result.data };
}

/** The newest version, which agents built from this release send. */
export const LATEST_INGEST_VERSION = INGEST_FORMAT_VERSION;
