import type { Reading } from '@peregrine/schema';

/** Values that `threshold` rules compare, taken from one reading. */
export interface Metrics {
  collectedAt: string;
  cpuPercent: number;
  memoryPercent: number;
  disks: { mount: string; percent: number }[];
  /** AEM replication queues by agent, and overdue WP-Cron events as `wp-cron`. */
  queues: { name: string; size: number }[];
  /** Error and fatal log lines per minute since the previous reading. */
  errorRate: number;
}

const percent = (used: number, total: number) => (total > 0 ? (used / total) * 100 : 0);
const round = (value: number) => Math.round(value * 10) / 10;

/**
 * Reads the metrics of a reading. `previousCollectedAt` is when the server's previous
 * reading was taken; the error rate spreads the reading's log lines over that gap.
 */
export function metricsFromReading(reading: Reading, previousCollectedAt?: Date): Metrics {
  const { host } = reading;
  const errors = reading.logs
    .filter((group) => group.level !== 'warn')
    .reduce((sum, group) => sum + group.count, 0);

  return {
    collectedAt: reading.collectedAt,
    cpuPercent: round(host.cpu.usagePercent ?? (host.cpu.load[0] / host.cpu.cores) * 100),
    memoryPercent: round(percent(host.memory.usedBytes, host.memory.totalBytes)),
    disks: host.disks.map((d) => ({
      mount: d.mount,
      percent: round(percent(d.usedBytes, d.totalBytes)),
    })),
    queues: queues(reading),
    errorRate: round(errors / windowMinutes(reading.collectedAt, previousCollectedAt)),
  };
}

function queues(reading: Reading): Metrics['queues'] {
  const { aem, wordpress } = reading.platform;
  const found = (aem?.replicationQueues ?? []).map((q) => ({ name: q.agent, size: q.pending }));
  if (wordpress?.overdueCronEvents !== undefined) {
    found.push({ name: 'wp-cron', size: wordpress.overdueCronEvents });
  }
  return found;
}

/** At least a minute, so a reading sent right after another does not inflate the rate. */
function windowMinutes(collectedAt: string, previous: Date | undefined): number {
  if (!previous) return 1;
  const minutes = (new Date(collectedAt).getTime() - previous.getTime()) / 60_000;
  return Math.max(1, minutes);
}
