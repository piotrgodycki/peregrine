import { durationSeconds, type Rule, type Severity } from '@peregrine/schema';
import type { Metrics } from './metrics.js';

/** What the central service knows about one server of a project. */
export interface ServerState {
  serverId: string;
  /** From the newest reading; absent until the server reports. */
  metrics?: Metrics;
  processes: { name: string; status: string }[];
  silentSince: Date | null;
}

/** An open vulnerability finding, as the `vulnerability` rule sees it. */
export interface FindingState {
  serverId: string;
  advisoryId: string;
  aliases: string[];
  summary: string;
  /** The advisory's severity; `unknown` counts as medium. */
  severity: Severity | 'unknown';
  name: string;
  version: string;
  fixedVersions: string[];
  lastConfirmedAt: Date;
}

/** A rule whose condition holds right now for one subject. */
export interface Observation {
  ruleId: string;
  ruleType: Rule['type'];
  /** What the condition is about, unique within the rule: a server, a mount, an advisory. */
  subject: string;
  serverId: string | null;
  severity: Severity;
  title: string;
  details: Record<string, unknown>;
  /** When the signal was taken; a later one counts as another occurrence. */
  observedAt: Date;
  /** How long the condition has to hold before it opens an incident. */
  holdSeconds: number;
  /** When the condition started, if the source knows (silence). */
  since?: Date;
}

export interface ProjectEvaluation {
  observations: Observation[];
  /**
   * Servers whose metrics and processes are unknown because the agent is silent. Their
   * threshold and process incidents are left as they are.
   */
  silentServers: string[];
}

const SEVERITY_RANK: Record<Severity | 'unknown', number> = {
  critical: 4,
  high: 3,
  medium: 2,
  unknown: 2,
  low: 1,
};

const METRIC_LABEL = {
  cpu_percent: 'CPU',
  memory_percent: 'Memory',
  disk_percent: 'Disk',
  queue_size: 'Queue',
  error_rate: 'Error rate',
} as const;

type ThresholdRule = Extract<Rule, { type: 'threshold' }>;

/** Every condition of a project's rules that holds now. Cost rules wait for cost data. */
export function observeProject(
  rules: Rule[],
  servers: ServerState[],
  findings: FindingState[],
): ProjectEvaluation {
  const observations: Observation[] = [];
  for (const rule of rules) {
    if (rule.type === 'vulnerability') {
      observations.push(...observeFindings(rule, findings));
      continue;
    }
    for (const server of servers) {
      observations.push(...observeServer(rule, server));
    }
  }
  return {
    observations,
    silentServers: servers.filter((s) => s.silentSince).map((s) => s.serverId),
  };
}

function observeServer(rule: Rule, server: ServerState): Observation[] {
  const { metrics, serverId } = server;
  switch (rule.type) {
    case 'heartbeat':
      if (!server.silentSince) return [];
      return [
        {
          ...base(rule, serverId, serverId),
          title: `No readings from ${serverId}`,
          details: { silentSince: server.silentSince.toISOString() },
          observedAt: server.silentSince,
          holdSeconds: 0,
          since: server.silentSince,
        },
      ];
    case 'process': {
      if (!metrics || server.silentSince) return [];
      const process = server.processes.find((p) => p.name === rule.process);
      if (!process || process.status === 'running') return [];
      return [
        {
          ...base(rule, `${serverId}:${rule.process}`, serverId),
          title: `${rule.process} is ${process.status} on ${serverId}`,
          details: { process: rule.process, status: process.status },
          observedAt: new Date(metrics.collectedAt),
          holdSeconds: durationSeconds(rule.for),
        },
      ];
    }
    case 'threshold':
      if (!metrics || server.silentSince) return [];
      return measure(rule, metrics)
        .filter(({ value }) => compare(value, rule.operator, rule.value))
        .map(({ name, value }) => ({
          ...base(rule, name ? `${serverId}:${name}` : serverId, serverId),
          title: `${METRIC_LABEL[rule.metric]}${name ? ` ${name}` : ''} at ${format(rule, value)} on ${serverId}`,
          details: {
            metric: rule.metric,
            ...(name ? { target: name } : {}),
            value,
            operator: rule.operator,
            threshold: rule.value,
          },
          observedAt: new Date(metrics.collectedAt),
          holdSeconds: durationSeconds(rule.for),
        }));
    default:
      return [];
  }
}

/** One value per target: the host, each mount, each queue. */
function measure(rule: ThresholdRule, metrics: Metrics): { name?: string; value: number }[] {
  switch (rule.metric) {
    case 'cpu_percent':
      return [{ value: metrics.cpuPercent }];
    case 'memory_percent':
      return [{ value: metrics.memoryPercent }];
    case 'error_rate':
      return [{ value: metrics.errorRate }];
    case 'disk_percent':
      return metrics.disks.map((d) => ({ name: d.mount, value: d.percent }));
    case 'queue_size':
      return metrics.queues.map((q) => ({ name: q.name, value: q.size }));
  }
}

function compare(value: number, operator: ThresholdRule['operator'], threshold: number): boolean {
  switch (operator) {
    case '>':
      return value > threshold;
    case '>=':
      return value >= threshold;
    case '<':
      return value < threshold;
    case '<=':
      return value <= threshold;
  }
}

function format(rule: ThresholdRule, value: number): string {
  const unit = rule.metric.endsWith('_percent') ? '%' : rule.metric === 'error_rate' ? '/min' : '';
  return `${value}${unit} (${rule.operator} ${rule.value}${unit})`;
}

/** One observation per advisory and package, listing every affected server. */
function observeFindings(
  rule: Extract<Rule, { type: 'vulnerability' }>,
  findings: FindingState[],
): Observation[] {
  const groups = new Map<string, FindingState[]>();
  for (const finding of findings) {
    if (SEVERITY_RANK[finding.severity] < SEVERITY_RANK[rule.minSeverity]) continue;
    const key = `${finding.advisoryId}:${finding.name}`;
    groups.set(key, [...(groups.get(key) ?? []), finding]);
  }
  return [...groups.entries()].map(([subject, group]) => {
    const [first] = group as [FindingState, ...FindingState[]];
    const cve = first.aliases.find((a) => a.startsWith('CVE-'));
    const servers = [...new Set(group.map((f) => f.serverId))].sort();
    return {
      ...base(rule, subject, null),
      title: `${first.name}: ${cve ?? first.advisoryId} ${first.summary}`.trim(),
      details: {
        advisoryId: first.advisoryId,
        aliases: first.aliases,
        advisorySeverity: first.severity,
        package: first.name,
        servers: servers.map((serverId) => ({
          serverId,
          versions: [
            ...new Set(group.filter((f) => f.serverId === serverId).map((f) => f.version)),
          ],
        })),
        fixedVersions: [...new Set(group.flatMap((f) => f.fixedVersions))],
      },
      observedAt: new Date(Math.max(...group.map((f) => f.lastConfirmedAt.getTime()))),
      holdSeconds: 0,
    };
  });
}

function base(rule: Rule, subject: string, serverId: string | null) {
  return { ruleId: rule.id, ruleType: rule.type, subject, serverId, severity: rule.severity };
}
