/** Why an incident is announced. */
export type NotificationKind = 'opened' | 'reopened' | 'escalated' | 'resolved';

export interface IncidentSnapshot {
  id: number;
  projectId: string;
  projectName: string;
  serverId: string | null;
  ruleId: string;
  severity: string;
  title: string;
  details: Record<string, unknown>;
  openedAt: Date;
  lastSeenAt: Date;
  occurrences: number;
  /** For `escalated`: the severity before. */
  previousSeverity?: string;
  /** For `resolved`: `cleared`, `manual` or `rule-removed`. */
  resolution?: string | null;
}

export interface MessageContent {
  subject: string;
  text: string;
}

const HEADLINE: Record<NotificationKind, (i: IncidentSnapshot) => string> = {
  opened: (i) => i.severity.toUpperCase(),
  reopened: (i) => `REOPENED ${i.severity.toUpperCase()}`,
  escalated: (i) => `NOW ${i.severity.toUpperCase()}`,
  resolved: () => 'RESOLVED',
};

const RESOLUTION: Record<string, string> = {
  cleared: 'The rule no longer sees the problem.',
  manual: 'Someone resolved it by hand.',
  'rule-removed': 'Its rule was removed from the configuration.',
};

const EMAIL_SIGNATURE =
  'Peregrine. You get this as an owner of the project in a role the rule notifies.';

/** Plain text that reads well in any mail client and, later, in a Teams card. */
export function renderIncidentMessage(
  kind: NotificationKind,
  incident: IncidentSnapshot,
  { signature = EMAIL_SIGNATURE }: { signature?: string } = {},
): MessageContent {
  const where = incident.serverId
    ? `${incident.projectId}/${incident.serverId}`
    : incident.projectId;
  // ASCII only, so mail clients show the subject as is rather than encoded.
  const subject = `[Peregrine] [${HEADLINE[kind](incident)}] ${incident.projectId}: ${incident.title}`;

  const lines = [intro(kind, incident), ''];
  lines.push(
    `Incident:  #${incident.id} ${incident.title}`,
    `Severity:  ${incident.severity}`,
    `Project:   ${incident.projectName} (${where})`,
    `Rule:      ${incident.ruleId}`,
    `Opened:    ${iso(incident.openedAt)}`,
    `Last seen: ${iso(incident.lastSeenAt)} (${incident.occurrences}× in total)`,
  );
  const details = Object.entries(incident.details);
  if (details.length > 0) {
    lines.push('', 'Details:');
    for (const [key, value] of details) {
      lines.push(`  ${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);
    }
  }
  lines.push(
    '',
    `Look at it: peregrine incidents show ${incident.id}`,
    ...(kind === 'resolved'
      ? []
      : [`Take it:    peregrine incidents ack ${incident.id} --by <you>`]),
    '',
    '-- ',
    signature,
  );
  return { subject, text: lines.join('\n') };
}

function intro(kind: NotificationKind, incident: IncidentSnapshot): string {
  switch (kind) {
    case 'opened':
      return `A ${incident.severity} incident was opened in ${incident.projectName}.`;
    case 'reopened':
      return `An incident in ${incident.projectName} came back after it was resolved.`;
    case 'escalated':
      return `An incident in ${incident.projectName} went from ${incident.previousSeverity ?? 'a lower severity'} to ${incident.severity}.`;
    case 'resolved':
      return `An incident in ${incident.projectName} was resolved. ${RESOLUTION[incident.resolution ?? 'cleared'] ?? ''}`.trim();
  }
}

function iso(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}
