const SEVERITY_RANK: Record<string, number> = { critical: 4, high: 3, medium: 2, low: 1 };

/** Order of severities; unknown ones rank below `low`. */
export function severityRank(severity: string): number {
  return SEVERITY_RANK[severity] ?? 0;
}

export function atLeast(severity: string, minimum: string): boolean {
  return severityRank(severity) >= severityRank(minimum);
}
