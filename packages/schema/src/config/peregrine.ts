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
});

export type PeregrineFile = z.infer<typeof peregrineFile>;
