import { timeAgo } from './format';

/*
 * Incidents and events in words. Their details are JSON written by the central service;
 * a shape this file does not know yet falls back to showing nothing rather than failing.
 */

type Details = Record<string, unknown>;

const asDetails = (value: unknown): Details =>
  typeof value === 'object' && value !== null ? (value as Details) : {};

function text(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

const METRICS: Record<string, { label: string; unit: string }> = {
  cpu_percent: { label: 'CPU', unit: '%' },
  memory_percent: { label: 'Memory', unit: '%' },
  disk_percent: { label: 'Disk', unit: '%' },
  error_rate: { label: 'Errors in the logs', unit: ' per minute' },
  queue_size: { label: 'Queue', unit: ' waiting' },
};

/** What a rule measured or saw, as label and value pairs. */
export function incidentFacts(
  ruleType: string,
  details: unknown,
  now: Date = new Date(),
): [string, string][] {
  const d = asDetails(details);
  switch (ruleType) {
    case 'threshold': {
      const metric = METRICS[text(d.metric)] ?? { label: text(d.metric), unit: '' };
      const target = text(d.target);
      return [
        [target ? `${metric.label} ${target}` : metric.label, `${text(d.value)}${metric.unit}`],
        ['Alerts when', `${text(d.operator)} ${text(d.threshold)}${metric.unit}`],
      ];
    }
    case 'process':
      return [
        ['Process', text(d.process)],
        ['State', text(d.status)],
      ];
    case 'heartbeat':
      return typeof d.silentSince === 'string'
        ? [['Last heard from', timeAgo(new Date(d.silentSince), now)]]
        : [];
    default:
      return [];
  }
}

export interface AffectedPackage {
  name: string;
  advisoryId: string;
  advisorySeverity: string;
  cve: string | undefined;
  fixedVersions: string[];
  servers: { serverId: string; versions: string[] }[];
}

/** The package a vulnerability incident is about, or undefined for other incidents. */
export function affectedPackage(ruleType: string, details: unknown): AffectedPackage | undefined {
  const d = asDetails(details);
  if (ruleType !== 'vulnerability' || !Array.isArray(d.servers)) return undefined;
  return {
    name: text(d.package),
    advisoryId: text(d.advisoryId),
    advisorySeverity: text(d.advisorySeverity),
    cve: strings(d.aliases).find((alias) => alias.startsWith('CVE-')),
    fixedVersions: strings(d.fixedVersions),
    servers: d.servers.map((server) => ({
      serverId: text(asDetails(server).serverId),
      versions: strings(asDetails(server).versions),
    })),
  };
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/** The load chart that shows what a threshold incident measured, and its limit. */
export function measuredLoad(
  ruleType: string,
  details: unknown,
): { metric: 'cpuPercent' | 'memoryPercent' | 'diskPercent'; threshold: number } | undefined {
  const d = asDetails(details);
  if (ruleType !== 'threshold' || typeof d.threshold !== 'number') return undefined;
  const { threshold } = d;
  switch (d.metric) {
    case 'cpu_percent':
      return { metric: 'cpuPercent', threshold };
    case 'memory_percent':
      return { metric: 'memoryPercent', threshold };
    case 'disk_percent':
      return { metric: 'diskPercent', threshold };
    default:
      return undefined;
  }
}

/** One step of an incident's timeline; `person` is the name of who did it. */
export function describeIncidentEvent(
  type: string,
  details: unknown,
  person?: string,
): { title: string; note: string } {
  const d = asDetails(details);
  const by = person ? ` by ${person}` : '';
  const note = text(d.note);
  const issue = text(d.issueKey);
  switch (type) {
    case 'opened':
      return { title: 'Opened', note };
    case 'updated':
      return { title: 'Updated', note };
    case 'acknowledged':
      return { title: `Acknowledged${by}`, note };
    case 'resolved':
      if (person) return { title: `Resolved${by}`, note };
      return {
        title:
          d.resolution === 'rule-removed' ? 'Closed, its rule was removed' : 'Cleared on its own',
        note,
      };
    case 'reopened':
      return { title: 'Came back', note };
    case 'jira_issue_created':
      return { title: `Jira issue ${issue} created`, note };
    case 'fix_reported':
      return { title: `${issue} marked done in Jira`, note: note || 'Waiting for a reading' };
    case 'fix_withdrawn':
      return { title: `${issue} moved back in Jira`, note };
    case 'fix_not_confirmed':
      return { title: 'Still there after the fix', note: note || `${issue} was reopened` };
    default:
      return { title: capitalize(type.replaceAll('_', ' ')), note };
  }
}

/** One change on a server, and whether it is something to look at. */
export function describeServerEvent(
  type: string,
  details: unknown,
): { title: string; about: string; tone: 'bad' | 'good' | 'plain' } {
  const d = asDetails(details);
  const component = `${text(d.name)} ${text(d.version)}`.trim();
  switch (type) {
    case 'agent.first_reading':
      return {
        title: 'Agent connected',
        about: `${text(d.components)} components, ${text(d.processes)} processes`,
        tone: 'good',
      };
    case 'agent.silent':
      return { title: 'Agent went silent', about: '', tone: 'bad' };
    case 'agent.resumed':
      return { title: 'Agent reports again', about: '', tone: 'good' };
    case 'component.added':
      return { title: 'Component added', about: component, tone: 'plain' };
    case 'component.removed':
      return { title: 'Component removed', about: component, tone: 'plain' };
    case 'component.version_changed':
      return {
        title: d.direction === 'downgrade' ? 'Downgraded' : 'Upgraded',
        about: `${text(d.name)} ${text(d.from)} to ${text(d.to)}`,
        tone: 'plain',
      };
    case 'process.stopped':
      return {
        title: 'Process stopped',
        about: `${text(d.process)}, now ${text(d.status)}`,
        tone: 'bad',
      };
    case 'process.recovered':
      return { title: 'Process running again', about: text(d.process), tone: 'good' };
    case 'process.missing':
      return { title: 'Process no longer reported', about: text(d.process), tone: 'bad' };
    case 'process.restarted':
      return { title: 'Process restarted', about: text(d.process), tone: 'plain' };
    case 'vulnerability.found':
      return {
        title: 'Vulnerability found',
        about: `${component}, ${text(d.advisoryId)}`,
        tone: 'bad',
      };
    case 'vulnerability.resolved':
      return {
        title: 'Vulnerability gone',
        about: `${component}, ${text(d.advisoryId)}`,
        tone: 'good',
      };
    default:
      return { title: capitalize(type.replaceAll(/[._]/g, ' ')), about: '', tone: 'plain' };
  }
}

export function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
