# Rules and incidents

Rules from the configuration repository decide what counts as a problem. When a rule's
condition holds, the central service opens an **incident**; while the problem lasts the
incident is updated rather than duplicated, and when it clears the incident is resolved.

## Rules

Rules come from `rules.yaml` at the root (defaults for every project), with each project's
`overrides` applied and its own `rules` added. See [configuration](configuration.md#rules).

| Type            | Condition                                                                            | Subject                |
| --------------- | ------------------------------------------------------------------------------------ | ---------------------- |
| `threshold`     | A metric of the newest reading compared with `value`, holding for `for` (default 5m) | server, mount or queue |
| `heartbeat`     | No reading for `missingFor`                                                          | server                 |
| `process`       | The process is `stopped`, `failed` or `restarting` for `for` (default 2m)            | server and process     |
| `vulnerability` | An open finding at or above `minSeverity`, see [vulnerabilities](vulnerabilities.md) | advisory and package   |
| `cost`          | Accepted, but not evaluated until cost data is collected (a later step)              |                        |

Threshold metrics:

| Metric           | Value                                                                           |
| ---------------- | ------------------------------------------------------------------------------- |
| `cpu_percent`    | CPU usage the agent measured, or the 1-minute load average divided by the cores |
| `memory_percent` | Used memory                                                                     |
| `disk_percent`   | Each mount separately (`/`, `/var`…)                                            |
| `queue_size`     | Each AEM replication queue by agent, and overdue WP-Cron events as `wp-cron`    |
| `error_rate`     | `error` and `fatal` log lines per minute since the server's previous reading    |

`for` is measured between readings, not by the clock: CPU above 75% for 10 minutes needs
readings spanning 10 minutes that all show it. A reading in between that does not show it
starts the count again. A server that stops reporting therefore cannot keep a threshold
going; the `heartbeat` rule reports it instead.

A process that disappears from the readings is recorded as a `process.missing` event
(see [inventory](inventory.md#events)) but does not open a `process` incident, since a
server may simply not run it.

## Incidents

An incident's fingerprint is its project, rule and subject: `shop-frontend`, `high-cpu`,
`web-1`. While it is not resolved, every evaluation that sees the problem in a new reading
or scan adds an occurrence and updates its title and details; the same problem sent 50
times is one incident with 50 occurrences.

| Status         | Meaning                                                             |
| -------------- | ------------------------------------------------------------------- |
| `open`         | The rule sees the problem                                           |
| `acknowledged` | Someone is looking into it; it still resolves on its own when fixed |
| `resolved`     | The problem cleared, the rule was removed, or someone resolved it   |

A problem that comes back within `incidents.reopenWithin` in `peregrine.yaml` (default
`24h`) after its incident was resolved **reopens** that incident instead of opening a new
one, so a flapping service keeps a single history. An incident resolved by hand while its
rule still sees the problem is reopened by the next evaluation.

Incidents about a server that went silent keep their state: its last metrics are not
trusted, but the problem is not called fixed either.

Every change is kept in the incident's timeline: `opened`, `severity_changed`,
`acknowledged`, `resolved` (with `cleared`, `manual` or `rule-removed`) and `reopened`.

## When rules are evaluated

- after every accepted reading, for the reading's project, before the response;
- after the silence check finds agents that went silent;
- after a vulnerability scan that found or resolved findings;
- when the API starts, so a rule removed from the configuration resolves its incidents.

Evaluating a project twice changes nothing, and evaluations of one project run one at a
time, also across API instances.

## Commands

```sh
peregrine incidents list [project] [--status open acknowledged resolved | all]
peregrine incidents show 12
peregrine incidents ack 12 --by anna
peregrine incidents resolve 12 --by anna --note "restarted the worker"
```

`--by` takes a person id from `people.yaml`. All commands take `--database-url` (default
`$DATABASE_URL`); `list` and `show` also take `--json`.

Example, from the simulator's `outage`, `degraded` and `vulnerable` scenarios:

```text
ID  SEVERITY  STATUS  PROJECT         TITLE                                               SEEN  LAST SEEN
7   critical  open    shop-frontend   lodash: CVE-2021-23337 Command Injection in lodash  1×    2026-12-19T23:18:34Z
2   critical  open    shop-frontend   checkout-worker is failed on web-2                  48×   2026-12-19T23:18:32Z
5   high      open    corporate-site  Queue flush at 405 (> 100) on publish-1             5×    2026-12-19T23:18:33Z
4   high      open    corporate-site  Error rate at 44/min (> 20/min) on publish-1        15×   2026-12-19T23:18:33Z
1   medium    open    shop-frontend   Memory at 94.8% (> 85%) on web-1                    3×    2026-12-19T23:18:31Z
```

To try a rule's `for` without waiting, the simulator can date readings a minute apart and
send them at once (raise `INGEST_RATE_LIMIT_PER_MINUTE` for this):

```sh
peregrine-simulator -p node -s outage --backfill --interval 1m -n 50 --token $TOKEN
```

Owners are told about incident changes by [email](notifications.md), and projects mapped to
Jira get [an issue](jira.md) per incident.
