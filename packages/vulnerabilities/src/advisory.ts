import { z } from 'zod';
import { cvss3BaseScore, severityFromScore } from './cvss.js';

/*
 * Advisories in the OSV format (https://ossf.github.io/osv-schema/). Only the fields
 * Peregrine uses are read; everything else is ignored.
 */

export type AdvisorySeverity = 'critical' | 'high' | 'medium' | 'low' | 'unknown';

export interface Advisory {
  id: string;
  aliases: string[];
  summary: string;
  published: string | null;
  modified: string;
  /** Set when the advisory was retracted; its findings are resolved. */
  withdrawn: string | null;
  severity: AdvisorySeverity;
  cvssScore: number | null;
  cvssVector: string | null;
  url: string;
  affected: AffectedPackage[];
}

export interface AffectedPackage {
  ecosystem: string;
  name: string;
  /** Versions that end an affected range, lowest first. */
  fixed: string[];
}

const osvRecord = z.object({
  id: z.string().min(1),
  modified: z.string().min(1),
  published: z.string().optional(),
  withdrawn: z.string().optional(),
  aliases: z.array(z.string()).default([]),
  summary: z.string().optional(),
  details: z.string().optional(),
  severity: z.array(z.object({ type: z.string(), score: z.string() })).default([]),
  affected: z
    .array(
      z.object({
        package: z.object({ ecosystem: z.string(), name: z.string() }).optional(),
        ranges: z
          .array(z.object({ type: z.string(), events: z.array(z.record(z.string(), z.string())) }))
          .default([]),
      }),
    )
    .default([]),
  database_specific: z.object({ severity: z.string().optional() }).loose().optional(),
});

// The GitHub Advisory Database rates advisories with its own words.
const GITHUB_SEVERITY: Record<string, AdvisorySeverity> = {
  CRITICAL: 'critical',
  HIGH: 'high',
  MODERATE: 'medium',
  LOW: 'low',
};

export function parseAdvisory(record: unknown): Advisory {
  const result = osvRecord.safeParse(record);
  if (!result.success) {
    throw new Error(`Invalid OSV record: ${result.error.issues[0]?.message ?? 'unknown error'}`);
  }
  const osv = result.data;
  const vector = osv.severity.find((s) => s.type === 'CVSS_V3')?.score ?? null;
  const score = vector ? (cvss3BaseScore(vector) ?? null) : null;

  return {
    id: osv.id,
    aliases: osv.aliases,
    summary: osv.summary ?? firstLine(osv.details) ?? osv.id,
    published: osv.published ?? null,
    modified: osv.modified,
    withdrawn: osv.withdrawn ?? null,
    severity: rateSeverity(osv.database_specific?.severity, score),
    cvssScore: score,
    cvssVector: vector,
    url: `https://osv.dev/vulnerability/${encodeURIComponent(osv.id)}`,
    affected: osv.affected.flatMap((entry) =>
      entry.package
        ? [
            {
              ecosystem: entry.package.ecosystem,
              name: entry.package.name,
              fixed: entry.ranges.flatMap((r) =>
                r.events.flatMap((e) => (e.fixed ? [e.fixed] : [])),
              ),
            },
          ]
        : [],
    ),
  };
}

/** Versions that fix the advisory for one package; an advisory can list several packages. */
export function fixedVersions(advisory: Advisory, ecosystem: string, name: string): string[] {
  const versions = advisory.affected
    .filter((a) => a.ecosystem === ecosystem && a.name === name)
    .flatMap((a) => a.fixed);
  return [...new Set(versions)].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
}

function rateSeverity(github: string | undefined, score: number | null): AdvisorySeverity {
  const rated = github ? GITHUB_SEVERITY[github.toUpperCase()] : undefined;
  if (rated) return rated;
  if (score === null) return 'unknown';
  const fromScore = severityFromScore(score);
  return fromScore === 'none' ? 'low' : fromScore;
}

function firstLine(text: string | undefined): string | undefined {
  return text
    ?.split('\n')
    .find((line) => line.trim() !== '')
    ?.trim();
}
