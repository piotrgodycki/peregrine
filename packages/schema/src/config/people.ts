import { z } from 'zod';
import { formatVersion, slug } from './common.js';

export const person = z.strictObject({
  id: slug,
  name: z.string().min(1),
  email: z.email(),
  /**
   * Projects the person sees in the panel, the chat and Peregrine's MCP server: `assigned`
   * for those that name them as an owner or viewer, `all` for every project.
   */
  access: z.enum(['assigned', 'all']).default('assigned'),
  /** Atlassian account used as the Jira assignee. */
  jira: z.strictObject({ accountId: z.string().min(1) }).optional(),
  /** Slack member ID (Profile → ⋮ → Copy member ID), used for @mentions in Slack. */
  slack: z
    .strictObject({
      userId: z.string().regex(/^[UW][A-Z0-9]{2,}$/, 'use the Slack member ID, e.g. U012AB3CD'),
    })
    .optional(),
  /** Discord user ID (Developer Mode on, then the profile → Copy User ID), for @mentions in Discord. */
  discord: z
    .strictObject({
      userId: z.string().regex(/^[0-9]{17,20}$/, 'use the Discord user ID, e.g. 80351110224678912'),
    })
    .optional(),
});

/** `people.yaml`: everyone who can own or see a project or receive notifications. */
export const peopleFile = z.strictObject({
  version: formatVersion,
  people: z.array(person).min(1),
});

export type Person = z.infer<typeof person>;
export type PeopleFile = z.infer<typeof peopleFile>;
