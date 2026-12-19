import { z } from 'zod';
import { CONFIG_FORMAT_VERSION } from '../versions.js';

/** Lowercase identifier used for people, projects, servers, roles and rules. */
export const slug = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'use lowercase letters, digits and single hyphens');

export const SECRET_REF_PATTERN = /^\$\{secret:([A-Z][A-Z0-9_]*)\}$/;

/**
 * A reference to a secret kept outside the repository, such as
 * `${secret:TEAMS_WEBHOOK_SHOP}`. The value is resolved from the runtime
 * environment, so configuration repositories never contain credentials.
 */
export const secretRef = z
  .string()
  .regex(SECRET_REF_PATTERN, 'must be a secret reference like ${secret:NAME}');

/** Returns the secret name inside a reference, or undefined for any other string. */
export function secretName(value: string): string | undefined {
  return SECRET_REF_PATTERN.exec(value)?.[1];
}

export const formatVersion = z.literal(CONFIG_FORMAT_VERSION, {
  error: `only format version ${CONFIG_FORMAT_VERSION} is supported`,
});

export const severity = z.enum(['critical', 'high', 'medium', 'low']);
export type Severity = z.infer<typeof severity>;

/** Durations such as `30s`, `5m`, `2h` or `7d`. */
export const duration = z
  .string()
  .regex(/^[1-9][0-9]*(s|m|h|d)$/, 'use a duration like 30s, 5m, 2h or 7d');

const DURATION_UNITS = { s: 1, m: 60, h: 3600, d: 86_400 } as const;

/** Seconds in a duration such as `15m`; throws on anything `duration` would reject. */
export function durationSeconds(value: string): number {
  const match = /^([1-9][0-9]*)(s|m|h|d)$/.exec(value);
  if (!match) throw new Error(`Invalid duration "${value}"`);
  return Number(match[1]) * DURATION_UNITS[match[2] as keyof typeof DURATION_UNITS];
}
