import type { ReadingV1Input } from '@peregrine/schema';
import type { ProfileContext } from '../profile.js';
import { round } from '../random.js';

type Host = ReadingV1Input['host'];
type LogGroup = NonNullable<ReadingV1Input['logs']>[number];
type Check = NonNullable<ReadingV1Input['checks']>[number];

const GB = 1024 ** 3;

/** Host metrics that drift slowly between readings, with spikes when degraded. */
export function host(
  ctx: ProfileContext,
  spec: { cores: number; memoryGb: number; diskGb: number; os: string; baseLoad: number },
): Host {
  const { random, tick, scenario } = ctx;
  const wave = Math.sin(tick / 6) * 0.15 + 1;
  const busy = scenario === 'degraded' ? 2.6 : 1;
  const load1 = round(spec.baseLoad * spec.cores * wave * busy * random.between(0.85, 1.15));
  const memoryShare =
    scenario === 'degraded' ? random.between(0.88, 0.95) : random.between(0.45, 0.6);
  return {
    hostname: ctx.hostname,
    os: { platform: 'linux', name: spec.os, kernel: '6.8.0-49-generic', arch: 'x64' },
    uptimeSeconds: 12 * 86_400 + tick * ctx.intervalSeconds,
    cpu: {
      cores: spec.cores,
      load: [load1, round(load1 * 0.9), round(load1 * 0.8)],
      usagePercent: round(Math.min(100, (load1 / spec.cores) * 100 * random.between(0.7, 0.9)), 1),
    },
    memory: {
      totalBytes: spec.memoryGb * GB,
      usedBytes: Math.round(spec.memoryGb * GB * memoryShare),
    },
    disks: [
      {
        mount: '/',
        totalBytes: spec.diskGb * GB,
        // Grows by about 50 MB per reading, as logs and uploads do.
        usedBytes: Math.round(spec.diskGb * GB * 0.52 + tick * 50 * 1024 ** 2),
      },
    ],
  };
}

export function check(
  ctx: ProfileContext,
  name: string,
  url: string,
  { down = false, slow = false }: { down?: boolean; slow?: boolean } = {},
): Check {
  const { random } = ctx;
  if (down) {
    return { name, url, durationMs: 5000, error: 'connect ECONNREFUSED 127.0.0.1:443' };
  }
  return {
    name,
    url,
    statusCode: 200,
    durationMs: Math.round(slow ? random.between(2500, 6000) : random.between(60, 280)),
    certificateDaysLeft: 74 - Math.floor((ctx.tick * ctx.intervalSeconds) / 86_400),
  };
}

/** A group of identical log lines seen during the last interval. */
export function logGroup(
  ctx: ProfileContext,
  entry: Pick<LogGroup, 'source' | 'level' | 'fingerprint' | 'message'>,
  count: number,
): LogGroup {
  const last = ctx.now.getTime() - ctx.random.int(1, 20) * 1000;
  const first = last - ctx.random.int(5, Math.max(6, ctx.intervalSeconds - 25)) * 1000;
  return {
    ...entry,
    count,
    firstSeenAt: new Date(first).toISOString(),
    lastSeenAt: new Date(last).toISOString(),
  };
}
