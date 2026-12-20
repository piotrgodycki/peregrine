# Jira

Peregrine opens a Jira issue for each incident that matters to a project, keeps it up to
date while the incident lasts, and listens to Jira: an issue moved to Done is a reported
fix, which the next reading confirms or refutes.

## Configuration

```yaml
# peregrine.yaml
integrations:
  jira:
    url: https://example.atlassian.net
    user: peregrine@example.com # the Atlassian account Peregrine acts as
    apiToken: ${secret:JIRA_API_TOKEN}
    webhookSecret: ${secret:JIRA_WEBHOOK_SECRET}
```

```yaml
# projects/shop-frontend/project.yaml
jira:
  projectKey: SHOP
  minSeverity: medium # default
  issueTypes: # defaults
    bug: Bug
    task: Task
    security: Bug
  labels: [peregrine] # default
```

```yaml
# people.yaml
people:
  - id: anna
    jira:
      accountId: 5b10a2844c20165700ede21g
```

Create the API token for the `user` account at
<https://id.atlassian.com/manage-profile/security/api-tokens>. The account needs to
browse, create, comment on and transition issues in the mapped projects. Both secrets
come from the environment variables that `${secret:...}` names. Without the API token
Jira calls wait in the outbox, and Peregrine logs why at startup.

A project without `jira` gets no issues.

## Issues

| Incident change                | In Jira                                                            |
| ------------------------------ | ------------------------------------------------------------------ |
| Opened at or above minSeverity | an issue is created                                                |
| Escalated                      | a comment; an issue is created if the incident now reaches the bar |
| Resolved                       | a comment; the issue is left for the team to close                 |
| Reopened                       | the issue moves back to a to-do status, with a comment             |

The issue is created in `projectKey` with:

- **Type:** `issueTypes.security` for vulnerability rules, `issueTypes.task` for cost
  rules, `issueTypes.bug` for the rest.
- **Summary:** `[CRITICAL] checkout-worker is failed on web-2`.
- **Description:** the same text as the [notification](notifications.md).
- **Labels:** `labels`.
- **Assignee:** the first owner the rule [notifies](notifications.md#who-is-told) who has
  a `jira.accountId` in `people.yaml`. With none, the issue is unassigned.

To reopen an issue Peregrine picks the workflow's transition to a status in the "To Do"
category, or else "In Progress". A workflow with no way back from Done makes the call
fail, and `peregrine jira` shows why.

## Done in Jira

Moving the issue to a status in the Done category does not resolve the incident:

1. The webhook records that a fix was reported (`fix_reported` in the incident's timeline).
2. The next reading or scan decides. If the rule no longer sees the problem, the incident
   is resolved as usual and the issue gets a comment saying so.
3. If a reading collected after the issue was marked done still sees the problem, the
   issue is reopened with a comment (`fix_not_confirmed` in the timeline).

Moving the issue out of Done before that withdraws the report.

## Webhook

In Jira, go to **Settings → System → WebHooks → Create a WebHook**:

- **URL:** `https://<your Peregrine>/v1/integrations/jira/webhook`
- **Secret:** generate one and store it as `JIRA_WEBHOOK_SECRET`
- **Events:** Issue → updated
- **JQL (optional):** `labels = peregrine`

Jira signs each delivery with `X-Hub-Signature: sha256=<HMAC-SHA256 of the body>`.
Peregrine refuses requests without a valid signature (`401`), answers `404` while
`webhookSecret` is not set, and ignores events about issues it did not create.

## Delivery

Jira calls go through an outbox like notifications: written with the incident change,
made by a BullMQ worker right after, and retried after 1 minute, 5 minutes, 30 minutes, 2
hours and 6 hours before they are marked `failed`. An incident's calls are made in order,
so a comment waits for its issue to exist. If creating the issue failed for good, the
calls after it fail too.

```sh
peregrine jira [--status pending done failed] [--incident 12] [--limit 50]
```

```text
ID  INCIDENT  ACTION          STATUS   TRIES  CREATED               NOTE
1   #1        create in SHOP  pending  1      2026-12-19T12:02:00Z  next try 2026-12-19T12:04:00Z: Jira answered 503
```

`peregrine incidents show <id>` prints the issue key and a reported fix:

```text
Jira:         SHOP-7 (marked done 2026-12-19T12:04:00Z by Tomasz, waiting for a reading)
```
