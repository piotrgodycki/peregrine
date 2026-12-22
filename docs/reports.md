# Monthly report

On the 1st of each month Peregrine sends last month's report by email to the people in
`reports.recipients`, to a Discord channel, or both:

```yaml
# peregrine.yaml
reports:
  recipients: # people from people.yaml, by email
    - anna
    - tomasz
  discord: # a Discord channel webhook, see docs/notifications.md
    webhook: ${secret:DISCORD_WEBHOOK_REPORTS}
```

Email goes through the email channel (`channels.email`) and Discord through the
`discord:reports` channel, both through the notification outbox, so the report is retried
like any other message and shows up in `peregrine notifications`. It is queued once per month, in the first three days of the
month, so a deploy in the middle of a month does not send an old report.

## Contents

| Section                  | What it shows                                                                                                      |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Incidents                | Opened by severity, resolved, and still open when the month ended                                                  |
| Reaction time            | Time to acknowledge and time to resolve, as the median and the 90th percentile, counted from when incidents opened |
| By project               | The same per project                                                                                               |
| Vulnerabilities open now | Open findings, most severe first, with the versions that fix them                                                  |
| Outdated versions        | Components that run somewhere in a lower version than the newest one in the inventory, and where                   |
| Costs                    | AI analysis spend over the last six months, and incidents of cost rules in the month                               |

Vulnerabilities and outdated versions are as they stand when the report is made. Hosting
and cloud costs join the cost section once the provider integrations exist.

## CLI

```sh
peregrine report                 # last month, as the email shows it
peregrine report 2026-11 --json  # the data of a month
```

`--config` (default: `$CONFIG_DIR`, then the current directory) points at the
configuration repository, for project names and the organization.
