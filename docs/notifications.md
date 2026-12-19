# Notifications

When an incident opens, comes back, gets more severe or is resolved, Peregrine tells the
people who own the project. Email is the first channel; Teams uses the same routing later.

## Who is told

Each rule may name the owner roles its incidents concern:

```yaml
# rules.yaml
rules:
  - id: high-cpu
    type: threshold
    metric: cpu_percent
    operator: '>'
    value: 85
    severity: medium
    notify: [devops]
```

The project's `owners` in `project.yaml` give the people in those roles. A rule without
`notify` tells every owner of the project, and so does a rule whose roles nobody holds in
that project, so an incident never reaches no one. A project's `overrides` may change
`notify` like any other field. Addresses in the project's `notifications.email.cc` get a
copy.

| Project       | Owners                         | `notify: [devops]` | no `notify`  |
| ------------- | ------------------------------ | ------------------ | ------------ |
| shop-frontend | frontend: anna, devops: tomasz | tomasz             | anna, tomasz |
| company-blog  | backend: ola                   | ola (no devops)    | ola          |

## When

| Change                             | Sent when                                                                       |
| ---------------------------------- | ------------------------------------------------------------------------------- |
| Opened                             | the incident is at or above `notifications.minSeverity` (default `medium`)      |
| Reopened                           | as above, and no message about it went out within `notifications.cooldown` (1h) |
| Escalated to a higher severity     | the new severity is at or above `minSeverity`                                   |
| Resolved (cleared or rule removed) | a message about the problem went out before                                     |

Acknowledging an incident, or resolving it by hand, sends nothing: the person doing it
already knows.

```yaml
# peregrine.yaml
channels:
  email:
    from: peregrine@example.com
    smtp:
      host: smtp.example.com
      port: 587
      user: peregrine@example.com
      password: ${secret:SMTP_PASSWORD}
notifications:
  minSeverity: medium
  cooldown: 1h
```

The SMTP password comes from the environment variable that `${secret:...}` names
(`SMTP_PASSWORD` above).

## Delivery

Messages are written to an outbox in the same transaction as the incident change, so a
message is neither lost nor sent for a change that did not happen. A BullMQ worker on
`REDIS_URL` delivers them right after, and a job every minute sends retries that came
due. A failed attempt is tried again after 1 minute, 5 minutes, 30 minutes, 2 hours and
6 hours; after that the message is marked `failed`. Each message is locked while it is
sent, so several API instances never send it twice. With `JOBS_ENABLED=false` messages
wait in the outbox.

Example:

```text
Subject: [Peregrine] [CRITICAL] shop-frontend: checkout-worker is failed on web-2

A critical incident was opened in Shop frontend.

Incident:  #1 checkout-worker is failed on web-2
Severity:  critical
Project:   Shop frontend (shop-frontend/web-2)
Rule:      checkout-queue-stopped
Opened:    2026-12-19T23:37:32Z
Last seen: 2026-12-19T23:37:32Z (1× in total)

Details:
  status: failed
  process: checkout-worker

Look at it: peregrine incidents show 1
Take it:    peregrine incidents ack 1 --by <you>
```

## Command

```sh
peregrine notifications [--status pending sent failed] [--incident 12] [--limit 50]
```

```text
ID  INCIDENT  KIND    CHANNEL  TO                  STATUS   TRIES  CREATED               NOTE
1   #1        opened  email    tomasz@example.com  pending  1      2026-12-19T12:02:00Z  next try 2026-12-19T12:04:00Z: connection refused
```
