/* Formatting shared by the panel's pages. Pure functions, so they are easy to test. */

export const SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;
export const INCIDENT_STATUSES = ['open', 'acknowledged', 'resolved'] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

/** "3 min ago", "5 h ago", "2 d ago"; "in the future" for clock skew. */
export function timeAgo(date: Date, now: Date = new Date()): string {
  const seconds = Math.round((now.getTime() - date.getTime()) / 1000);
  if (seconds < 0) return 'in the future';
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

/** UTC, to the minute: "2026-12-20 10:05 UTC". */
export function formatTime(date: Date | null): string {
  if (!date) return '—';
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** The first seven characters of a commit, or a note when the sync ran without one. */
export function shortCommit(commit: string | null): string {
  return commit ? commit.slice(0, 7) : 'no commit';
}

/** Open incidents per severity, most severe first, as "2 critical, 1 high". */
export function describeOpenIncidents(counts: Record<string, number>): string {
  const known = SEVERITIES.filter((s) => (counts[s] ?? 0) > 0).map((s) => `${counts[s] ?? 0} ${s}`);
  const other = Object.entries(counts)
    .filter(
      ([severity, count]) => count > 0 && !(SEVERITIES as readonly string[]).includes(severity),
    )
    .map(([severity, count]) => `${count} ${severity}`);
  const all = [...known, ...other];
  return all.length > 0 ? all.join(', ') : 'none';
}

/** Owners grouped by role: { devops: ['Tomasz Kowalski'], frontend: ['Anna Nowak'] }. */
export function ownersByRole(owners: { role: string; name: string }[]): [string, string[]][] {
  const roles = new Map<string, string[]>();
  for (const owner of owners) roles.set(owner.role, [...(roles.get(owner.role) ?? []), owner.name]);
  return [...roles.entries()].sort(([a], [b]) => a.localeCompare(b));
}

/** The statuses an incident list shows, from the `status` search parameter. */
export function parseStatuses(value: string | string[] | undefined): IncidentStatus[] {
  if (value === 'all') return [...INCIDENT_STATUSES];
  const wanted = (Array.isArray(value) ? value : [value]).filter(
    (s): s is IncidentStatus =>
      s !== undefined && (INCIDENT_STATUSES as readonly string[]).includes(s),
  );
  return wanted.length > 0 ? wanted : ['open', 'acknowledged'];
}

/** A positive integer id from a route parameter, or undefined. */
export function parseId(value: string): number | undefined {
  if (!/^[1-9][0-9]{0,9}$/.test(value)) return undefined;
  const id = Number(value);
  return id <= 2_147_483_647 ? id : undefined;
}

/** Formats a US dollar amount for AI costs: "$0.16". */
export function formatUsd(amount: number): string {
  return `$${amount.toFixed(2)}`;
}
