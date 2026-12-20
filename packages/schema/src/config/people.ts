import { z } from 'zod';
import { formatVersion, slug } from './common.js';

export const person = z.strictObject({
  id: slug,
  name: z.string().min(1),
  email: z.email(),
  /** Atlassian account used as the Jira assignee. */
  jira: z.strictObject({ accountId: z.string().min(1) }).optional(),
  /** Microsoft Entra user principal name, used for @mentions in Teams. */
  teams: z.strictObject({ upn: z.email() }).optional(),
  /** Slack member ID (Profile → ⋮ → Copy member ID), used for @mentions in Slack. */
  slack: z
    .strictObject({
      userId: z.string().regex(/^[UW][A-Z0-9]{2,}$/, 'use the Slack member ID, e.g. U012AB3CD'),
    })
    .optional(),
});

/** `people.yaml`: everyone who can own a project or receive notifications. */
export const peopleFile = z.strictObject({
  version: formatVersion,
  people: z.array(person).min(1),
});

export type Person = z.infer<typeof person>;
export type PeopleFile = z.infer<typeof peopleFile>;
