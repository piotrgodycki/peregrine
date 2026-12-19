/*
 * CVSS 3.x base score, for advisories that carry only a vector. Formula and constants
 * from the CVSS v3.1 specification, section 7 (https://www.first.org/cvss/v3.1/specification-document).
 */

const WEIGHTS = {
  AV: { N: 0.85, A: 0.62, L: 0.55, P: 0.2 },
  AC: { L: 0.77, H: 0.44 },
  UI: { N: 0.85, R: 0.62 },
  CIA: { H: 0.56, L: 0.22, N: 0 },
} as const;

const PRIVILEGES = {
  unchanged: { N: 0.85, L: 0.62, H: 0.27 },
  changed: { N: 0.85, L: 0.68, H: 0.5 },
} as const;

export type CvssSeverity = 'none' | 'low' | 'medium' | 'high' | 'critical';

/** The base score of a `CVSS:3.0/…` or `CVSS:3.1/…` vector, or undefined. */
export function cvss3BaseScore(vector: string): number | undefined {
  const metrics = parseVector(vector);
  if (!metrics) return undefined;

  const scopeChanged = metrics.S === 'C';
  const weights = [
    pick(WEIGHTS.AV, metrics.AV),
    pick(WEIGHTS.AC, metrics.AC),
    pick(scopeChanged ? PRIVILEGES.changed : PRIVILEGES.unchanged, metrics.PR),
    pick(WEIGHTS.UI, metrics.UI),
    pick(WEIGHTS.CIA, metrics.C),
    pick(WEIGHTS.CIA, metrics.I),
    pick(WEIGHTS.CIA, metrics.A),
  ];
  if (!isComplete(weights) || (metrics.S !== 'U' && metrics.S !== 'C')) return undefined;
  const [av, ac, pr, ui, c, i, a] = weights;

  const iss = 1 - (1 - c) * (1 - i) * (1 - a);
  const impact = scopeChanged ? 7.52 * (iss - 0.029) - 3.25 * Math.pow(iss - 0.02, 15) : 6.42 * iss;
  if (impact <= 0) return 0;

  const exploitability = 8.22 * av * ac * pr * ui;
  const total = scopeChanged ? 1.08 * (impact + exploitability) : impact + exploitability;
  return roundUp(Math.min(total, 10));
}

export function severityFromScore(score: number): CvssSeverity {
  if (score === 0) return 'none';
  if (score < 4) return 'low';
  if (score < 7) return 'medium';
  if (score < 9) return 'high';
  return 'critical';
}

function parseVector(vector: string): Record<string, string> | undefined {
  const [prefix, ...parts] = vector.split('/');
  if (prefix !== 'CVSS:3.0' && prefix !== 'CVSS:3.1') return undefined;
  return Object.fromEntries(parts.map((part) => part.split(':') as [string, string]));
}

function isComplete(
  weights: (number | undefined)[],
): weights is [number, number, number, number, number, number, number] {
  return weights.length === 7 && weights.every((w) => w !== undefined);
}

function pick<T extends Record<string, number>>(table: T, key: string | undefined) {
  return key !== undefined && key in table ? table[key as keyof T] : undefined;
}

/** "Roundup" from CVSS 3.1 Appendix A, which avoids floating point surprises. */
function roundUp(value: number): number {
  const scaled = Math.round(value * 100_000);
  if (scaled % 10_000 === 0) return scaled / 100_000;
  return (Math.floor(scaled / 10_000) + 1) / 10;
}
