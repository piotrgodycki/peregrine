import { effectiveRules, type LoadedConfig } from '@peregrine/config';

export interface Recipient {
  personId: string;
  name: string;
  email: string;
  /** Slack member ID, for @mentions. */
  slackUserId?: string;
  /** Microsoft Entra user principal name, for @mentions in Teams. */
  teamsUpn?: string;
}

/** Who is told about an incident: owners by role, and addresses copied for the project. */
export interface Audience {
  to: Recipient[];
  cc: string[];
}

/**
 * Owners of the project in the roles the rule notifies. A rule without `notify`, or
 * whose roles nobody holds in this project, reaches every owner rather than no one.
 */
export function audienceFor(config: LoadedConfig, projectId: string, ruleId: string): Audience {
  const project = config.projects.find((p) => p.id === projectId);
  if (!project) return { to: [], cc: [] };

  const rule = effectiveRules(config, projectId).find((r) => r.id === ruleId);
  const owners = Object.entries(project.project.owners);
  const chosen = owners.filter(([role]) => rule?.notify?.includes(role) ?? true);
  const ids = new Set((chosen.length > 0 ? chosen : owners).flatMap(([, people]) => people));

  const to = config.people.people
    .filter((person) => ids.has(person.id))
    .map((person): Recipient => ({
      personId: person.id,
      name: person.name,
      email: person.email,
      ...(person.slack ? { slackUserId: person.slack.userId } : {}),
      ...(person.teams ? { teamsUpn: person.teams.upn } : {}),
    }));
  const addresses = new Set(to.map((r) => r.email.toLowerCase()));
  const cc = (project.project.notifications.email?.cc ?? []).filter(
    (email) => !addresses.has(email.toLowerCase()),
  );
  return { to, cc: [...new Set(cc)] };
}
