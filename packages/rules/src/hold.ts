import type { Observation } from './observe.js';

/** Where a condition stands: when it started and whether it held long enough to fire. */
export interface ConditionState {
  key: string;
  since: Date;
  firing: boolean;
}

export const conditionKey = (o: Pick<Observation, 'ruleId' | 'subject'>) =>
  `${o.ruleId}|${o.subject}`;

/**
 * Carries each condition's start over from the previous evaluation. A condition fires
 * once it has held for the rule's `for`, measured between readings rather than by the
 * clock, so a server that stops reporting cannot fire a stale threshold.
 */
export function advanceConditions(
  previous: ReadonlyMap<string, Date>,
  observations: Observation[],
): ConditionState[] {
  return observations.map((o) => {
    const key = conditionKey(o);
    const since = previous.get(key) ?? o.since ?? o.observedAt;
    const held = (o.observedAt.getTime() - since.getTime()) / 1000;
    return { key, since, firing: held >= o.holdSeconds };
  });
}
