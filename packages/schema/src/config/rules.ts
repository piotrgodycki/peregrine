import { z } from 'zod';
import { duration, formatVersion, severity, slug } from './common.js';

const ruleBase = {
  id: slug,
  description: z.string().optional(),
  severity,
  enabled: z.boolean().default(true),
  /** Owner roles told about the rule's incidents; every owner of the project when left out. */
  notify: z.array(slug).min(1).optional(),
};

/** Raises an incident when a metric stays above (or below) a value for a while. */
const thresholdRule = z.strictObject({
  ...ruleBase,
  type: z.literal('threshold'),
  metric: z.enum(['cpu_percent', 'memory_percent', 'disk_percent', 'queue_size', 'error_rate']),
  operator: z.enum(['>', '>=', '<', '<=']),
  value: z.number(),
  for: duration.default('5m'),
});

/** Raises an incident when an agent stops reporting. */
const heartbeatRule = z.strictObject({
  ...ruleBase,
  type: z.literal('heartbeat'),
  missingFor: duration,
});

/** Raises an incident when a watched process (worker, queue, service) is not running. */
const processRule = z.strictObject({
  ...ruleBase,
  type: z.literal('process'),
  process: z.string().min(1),
  for: duration.default('2m'),
});

/** Raises an incident when an installed component matches a known vulnerability. */
const vulnerabilityRule = z.strictObject({
  ...ruleBase,
  type: z.literal('vulnerability'),
  /** Ignore advisories below this severity. */
  minSeverity: severity.default('medium'),
});

/** Raises an incident when a cost grows faster than expected. */
const costRule = z.strictObject({
  ...ruleBase,
  type: z.literal('cost'),
  service: z.string().min(1),
  increasePercent: z.number().positive(),
  comparedTo: z.enum(['previous-week', 'previous-month']).default('previous-month'),
});

export const rule = z.discriminatedUnion('type', [
  thresholdRule,
  heartbeatRule,
  processRule,
  vulnerabilityRule,
  costRule,
]);

/**
 * Changes to an inherited rule. Only the fields given are replaced; `enabled: false`
 * switches the rule off for one project.
 */
export const ruleOverride = z.strictObject({
  id: slug,
  severity: severity.optional(),
  enabled: z.boolean().optional(),
  notify: z.array(slug).min(1).optional(),
  value: z.number().optional(),
  for: duration.optional(),
  missingFor: duration.optional(),
  minSeverity: severity.optional(),
  increasePercent: z.number().positive().optional(),
});

/**
 * `rules.yaml` at the root holds the defaults for every project. In a project
 * directory, `rules` adds project-only rules and `overrides` adjusts inherited ones.
 */
export const rulesFile = z.strictObject({
  version: formatVersion,
  rules: z.array(rule).default([]),
  overrides: z.array(ruleOverride).default([]),
});

export type Rule = z.infer<typeof rule>;
export type RuleOverride = z.infer<typeof ruleOverride>;
export type RulesFile = z.infer<typeof rulesFile>;
