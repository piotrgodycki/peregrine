import {
  type FindingFilter,
  type FindingRow,
  listFindings,
  scanVulnerabilities,
} from '@peregrine/db';
import { durationSeconds } from '@peregrine/schema';
import { createOsvClient, type OsvClient } from '@peregrine/vulnerabilities';
import {
  type CommandOutcome,
  type DatabaseDependencies,
  type DatabaseOptions,
  defaultDependencies,
  formatTable,
  withDatabase,
} from './shared.js';

type Env = Record<string, string | undefined>;
type MinSeverity = NonNullable<FindingFilter['minSeverity']>;

const SEVERITIES: readonly MinSeverity[] = ['critical', 'high', 'medium', 'low'];
const DEFAULT_OSV_URL = 'https://api.osv.dev/';

export interface ScanDependencies extends DatabaseDependencies {
  osv(baseUrl: string): OsvClient;
}

const defaultScanDependencies: ScanDependencies = {
  ...defaultDependencies,
  osv: (baseUrl) => createOsvClient({ baseUrl }),
};

export async function vulnerabilitiesListCommand(
  projectId: string | undefined,
  options: DatabaseOptions & { severity?: string },
  env: Env = process.env,
  deps: DatabaseDependencies = defaultDependencies,
): Promise<CommandOutcome> {
  const minSeverity = options.severity?.toLowerCase();
  if (minSeverity !== undefined && !isSeverity(minSeverity)) {
    return { ok: false, output: `✗ --severity must be one of ${SEVERITIES.join(', ')}.` };
  }
  return withDatabase(options, env, deps, async (db) => {
    const rows = await listFindings(db, {
      ...(projectId ? { projectId } : {}),
      ...(minSeverity ? { minSeverity } : {}),
    });
    if (options.json) return { ok: true, output: JSON.stringify(rows, null, 2) };
    if (rows.length === 0) return { ok: true, output: 'No open vulnerabilities.' };

    const servers = new Set(rows.map((r) => `${r.projectId}/${r.serverId}`)).size;
    return {
      ok: true,
      output: [
        formatTable([
          ['SEVERITY', 'SERVER', 'PACKAGE', 'FIXED IN', 'ADVISORY', 'SUMMARY'],
          ...rows.map((r) => [
            severityLabel(r),
            `${r.projectId}/${r.serverId}`,
            `${r.name}@${r.version}`,
            r.fixedVersions.join(', ') || '-',
            advisoryLabel(r),
            r.summary,
          ]),
        ]),
        '',
        `${rows.length} open ${rows.length === 1 ? 'finding' : 'findings'} on ${servers} ${servers === 1 ? 'server' : 'servers'}.`,
      ].join('\n'),
    };
  });
}

export async function vulnerabilitiesScanCommand(
  options: DatabaseOptions & { osvUrl?: string; cacheTtl?: string },
  env: Env = process.env,
  deps: ScanDependencies = defaultScanDependencies,
): Promise<CommandOutcome> {
  let cacheTtlSeconds = 0;
  if (options.cacheTtl !== undefined) {
    try {
      cacheTtlSeconds = durationSeconds(options.cacheTtl);
    } catch {
      return { ok: false, output: '✗ --cache-ttl must be a duration like 30m or 12h.' };
    }
  }
  const osv = deps.osv(options.osvUrl ?? env.OSV_API_URL ?? DEFAULT_OSV_URL);

  return withDatabase(options, env, deps, async (db) => {
    const summary = await scanVulnerabilities(db, osv, { now: deps.now(), cacheTtlSeconds });
    if (options.json) return { ok: true, output: JSON.stringify(summary, null, 2) };
    const lines = [
      `✓ Checked ${summary.checked} package versions (${summary.cached} from the cache, ${summary.advisoriesFetched} advisories fetched).`,
      `  ${summary.found} new ${summary.found === 1 ? 'finding' : 'findings'}, ${summary.resolved} resolved.`,
    ];
    if (summary.advisoryErrors > 0) {
      lines.push(
        `  ${summary.advisoryErrors} advisories could not be fetched; the next scan tries again.`,
      );
    }
    return { ok: true, output: lines.join('\n') };
  });
}

function isSeverity(value: string): value is MinSeverity {
  return (SEVERITIES as readonly string[]).includes(value);
}

function severityLabel(row: Pick<FindingRow, 'severity' | 'cvssScore'>): string {
  return row.cvssScore === null ? row.severity : `${row.severity} ${row.cvssScore.toFixed(1)}`;
}

/** The advisory id, with its CVE when it has one, since people search by CVE. */
function advisoryLabel(row: Pick<FindingRow, 'advisoryId' | 'aliases'>): string {
  const cve = row.aliases.find((alias) => alias.startsWith('CVE-'));
  return cve && cve !== row.advisoryId ? `${row.advisoryId} (${cve})` : row.advisoryId;
}
