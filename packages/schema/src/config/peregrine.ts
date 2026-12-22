import { z } from 'zod';
import { duration, formatVersion, secretRef, severity, slug } from './common.js';

const emailChannel = z.strictObject({
  from: z.email(),
  smtp: z.strictObject({
    host: z.string().min(1),
    port: z.number().int().min(1).max(65535).default(587),
    secure: z.boolean().default(false),
    user: z.string().min(1).optional(),
    password: secretRef.optional(),
  }),
});

const jiraIntegration = z.strictObject({
  /** Site URL, for example https://your-company.atlassian.net */
  url: z.url({ protocol: /^https$/ }),
  user: z.email(),
  apiToken: secretRef,
  webhookSecret: secretRef.optional(),
});

const usd = z.number().positive();

/** Prices in USD per million tokens, for a model the central service has no prices for. */
const modelPricing = z.strictObject({
  input: usd,
  output: usd,
  cacheWrite: usd.optional(),
  cacheRead: usd.optional(),
});

/**
 * AI analysis of incidents. Without this section Peregrine works the same, only
 * without analyses.
 */
const aiSettings = z.strictObject({
  provider: z.literal('claude').default('claude'),
  model: z.string().min(1).default('claude-opus-5-5'),
  apiKey: secretRef,
  /** How much the model thinks; higher costs more and takes longer. */
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('medium'),
  /** Incidents below this severity are not analysed. */
  minSeverity: severity.default('high'),
  budget: z
    .strictObject({
      /** An analysis stops once it has cost this much. */
      perIncidentUsd: usd.default(1),
      /** No analysis starts once the month's analyses have cost this much. */
      monthlyUsd: usd.default(50),
    })
    .default({ perIncidentUsd: 1, monthlyUsd: 50 }),
  /** Tool calls per analysis. */
  maxToolCalls: z.number().int().min(0).max(50).default(10),
  pricing: modelPricing.optional(),
  /** The chat in the web panel. Without this section the panel has no chat. */
  chat: z
    .strictObject({
      effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('low'),
      /** An answer stops once it has cost this much. */
      perAnswerUsd: usd.default(0.5),
      /** No answer starts once the month's chats have cost this much; separate from `budget`. */
      monthlyUsd: usd.default(20),
      /** Tool calls per answer. */
      maxToolCalls: z.number().int().min(1).max(50).default(15),
      /** Conversations are deleted this many days after their last message. */
      retentionDays: z.number().int().min(1).max(365).default(30),
    })
    .optional(),
});

/** `peregrine.yaml`: settings shared by every project. */
export const peregrineFile = z.strictObject({
  version: formatVersion,
  organization: z.string().min(1),
  /** Roles a person can hold in a project, e.g. frontend, backend, devops. */
  roles: z.array(slug).min(1),
  channels: z
    .strictObject({
      email: emailChannel.optional(),
    })
    .default({}),
  integrations: z
    .strictObject({
      jira: jiraIntegration.optional(),
    })
    .default({}),
  notifications: z
    .strictObject({
      /** Incidents below this severity are not sent. */
      minSeverity: severity.default('medium'),
      /** Incidents at or above this severity are also sent by email as a fallback. */
      emailFallbackFrom: severity.default('critical'),
      /** A reopened incident is not announced again within this time after its last message. */
      cooldown: z
        .string()
        .regex(/^[1-9][0-9]*(m|h)$/)
        .default('1h'),
    })
    .default({ minSeverity: 'medium', emailFallbackFrom: 'critical', cooldown: '1h' }),
  incidents: z
    .strictObject({
      /**
       * A problem that comes back within this time after its incident was resolved
       * reopens that incident instead of opening a new one.
       */
      reopenWithin: duration.default('24h'),
    })
    .default({ reopenWithin: '24h' }),
  ai: aiSettings.optional(),
  /** A monthly report on the 1st of each month, by email, in Discord or both. */
  reports: z
    .strictObject({
      /** People from people.yaml who get the report by email. */
      recipients: z.array(slug).min(1).optional(),
      /** A Discord channel webhook for the channel that gets the report. */
      discord: z.strictObject({ webhook: secretRef }).optional(),
    })
    .refine((r) => r.recipients !== undefined || r.discord !== undefined, {
      error: 'name recipients, a discord webhook or both',
    })
    .optional(),
});

export type PeregrineFile = z.infer<typeof peregrineFile>;
