# Notifications

When an incident opens, comes back, gets more severe or is resolved, Peregrine tells the
people who own the project, in the project's Teams and Slack channels and by email.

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

With a `user`, the connection must be encrypted: `secure: true` (usually port 465), or
STARTTLS, which the server has to offer. Otherwise nothing is sent and the message is
retried. Only a mail server on `localhost` may take a login without TLS.

## Email as a fallback

A project with a Teams or Slack channel gets email only for incidents at or above
`notifications.emailFallbackFrom` (default `critical`), so the inbox holds what must not be
missed and the chat holds the rest. A project without a chat channel gets every message by
email. A resolution goes to the channels that announced the problem.

```yaml
# peregrine.yaml
notifications:
  emailFallbackFrom: critical
```

| Project                | Severity | Teams / Slack | Email |
| ---------------------- | -------- | ------------- | ----- |
| with a chat channel    | high     | yes           | no    |
| with a chat channel    | critical | yes           | yes   |
| without a chat channel | high     | —             | yes   |

## Teams

A project with a Teams Workflows webhook gets each message in that channel as an
Adaptive Card that @mentions the owners the rule notifies. In Teams, open the channel's
**⋯ → Workflows**, pick **Post to a channel when a webhook request is received**, choose
the team and channel, and copy the URL it shows. Store it as a secret: it lets anyone who
has it post to the channel.

```yaml
# projects/shop-frontend/project.yaml
notifications:
  teams:
    webhook: ${secret:TEAMS_WEBHOOK_SHOP}
```

```yaml
# people.yaml
people:
  - id: tomasz
    teams:
      upn: tomasz@example.com # Microsoft Entra user principal name, usually the work email
```

An owner without `teams.upn` is named instead of mentioned, and
`peregrine config validate` warns about it. The card shows the mentions, the headline in
the severity's color (red for critical and high, yellow for medium and low, green when
resolved) and the details as plain text.

Whether a Workflows post can @mention people depends on the tenant: try it on a test
channel first. If the mention shows as plain text, the card still arrives and names the
owner.

Without the webhook's secret in the environment the API logs that the channel is off, and
its messages fail after the retries. When Teams answers that the request is malformed or
the webhook is gone or not allowed (400, 401, 403, 404, 410, 413), the message fails at
once; throttling (429) and server errors are retried.

## Slack

A project with a Slack [incoming webhook](https://api.slack.com/messaging/webhooks) gets
each message in that channel too, with the same timing as Teams. Create the webhook in a
Slack app (Incoming Webhooks → Add New Webhook), pick the channel, and store the URL as a
secret: it lets anyone who has it post to the channel.

```yaml
# projects/shop-frontend/project.yaml
notifications:
  slack:
    webhook: ${secret:SLACK_WEBHOOK_SHOP}
```

```yaml
# people.yaml
people:
  - id: tomasz
    slack:
      userId: U04TOMASZ01 # Profile → ⋮ → Copy member ID
```

The message @mentions the owners the rule notifies; an owner without `slack.userId` is
named instead, and `peregrine config validate` warns about it. The headline comes first
and the details follow in a code block:

```text
@Tomasz Kowalski
[CRITICAL] shop-frontend: checkout-worker is failed on web-2
  A critical incident was opened in Shop frontend.
  Incident:  #1 checkout-worker is failed on web-2
  ...
```

Without the webhook's secret in the environment the API logs that the channel is off, and
its messages fail after the retries. When Slack answers that the webhook is gone, the
channel is archived or posting is not allowed (`no_service`, `channel_is_archived`,
`action_prohibited` and the like), the message fails at once: retrying cannot help.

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
