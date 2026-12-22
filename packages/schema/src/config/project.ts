import { z } from 'zod';
import { formatVersion, secretRef, severity, slug } from './common.js';

const server = z.strictObject({
  id: slug,
  hostname: z.string().min(1),
  environment: z.enum(['production', 'staging', 'development']).default('production'),
});

/**
 * A project without its own servers (AEM as a Cloud Service, Vercel, Netlify) is
 * monitored through the provider's API instead of an agent.
 */
const hostedPlatform = z.strictObject({
  provider: z.enum(['aem-cloud-service', 'vercel', 'netlify']),
  /** Provider-specific identifier such as a Cloud Manager program or a Vercel project. */
  id: z.string().min(1),
  apiToken: secretRef,
});

const jiraMapping = z.strictObject({
  projectKey: z.string().regex(/^[A-Z][A-Z0-9_]+$/, 'use the Jira project key, e.g. SHOP'),
  issueTypes: z
    .strictObject({
      bug: z.string().default('Bug'),
      task: z.string().default('Task'),
      security: z.string().default('Bug'),
    })
    .default({ bug: 'Bug', task: 'Task', security: 'Bug' }),
  labels: z.array(z.string().min(1)).default(['peregrine']),
  /** Open Jira issues only for incidents at or above this severity. */
  minSeverity: severity.default('medium'),
});

/**
 * Tools of one MCP server from `mcp.json`. Without an entry the analysis may use only
 * the tools the server marks read-only.
 */
const toolPolicy = z.strictObject({
  /** Tools to allow even though they are not marked read-only; `*` for every tool. */
  allow: z.array(z.string().min(1)).default([]),
  /** Tools never to use, even read-only ones. */
  deny: z.array(z.string().min(1)).default([]),
});

const projectAi = z.strictObject({
  /** Turn the AI analysis off for this project. */
  enabled: z.boolean().default(true),
  /** By server name from `mcp.json`. */
  tools: z.record(z.string(), toolPolicy).default({}),
});

/** `projects/<id>/project.yaml`: one monitored project. Its id is the directory name. */
export const projectFile = z
  .strictObject({
    version: formatVersion,
    name: z.string().min(1),
    description: z.string().optional(),
    stack: z.array(z.enum(['node', 'nextjs', 'aem', 'java', 'wordpress', 'php'])).min(1),
    servers: z.array(server).default([]),
    hosted: z.array(hostedPlatform).default([]),
    /** Role → people (by id from people.yaml) responsible for the project in that role. */
    owners: z.record(slug, z.array(slug).min(1)),
    /**
     * People (by id from people.yaml) who see the project without owning it, such as
     * managers and testers. They get no notifications.
     */
    viewers: z.array(slug).default([]),
    notifications: z
      .strictObject({
        email: z.strictObject({ cc: z.array(z.email()).default([]) }).optional(),
        /** A Slack incoming webhook; it posts to the channel chosen when it was created. */
        slack: z.strictObject({ webhook: secretRef }).optional(),
        /** A Discord channel webhook (Channel settings → Integrations → Webhooks). */
        discord: z.strictObject({ webhook: secretRef }).optional(),
      })
      .default({}),
    jira: jiraMapping.optional(),
    ai: projectAi.default({ enabled: true, tools: {} }),
  })
  .refine((p) => p.servers.length > 0 || p.hosted.length > 0, {
    error: 'a project needs at least one server or hosted platform to monitor',
    path: ['servers'],
  });

export type ProjectFile = z.infer<typeof projectFile>;
