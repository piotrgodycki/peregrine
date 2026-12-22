# AI analysis

Peregrine can ask an AI model to analyse an incident: what is wrong, the probable cause,
how urgent it is (P1 to P4) and what to do first. The analysis knows the project from
the configuration repository (its `context.md` and skills) and can look things up
through the project's MCP servers, such as its repository or error tracker.

The analysis is optional. Without the `ai` section, or without the API key, Peregrine
handles incidents exactly the same, only without analyses.

## Configuration

```yaml
# peregrine.yaml
ai:
  provider: claude # default; the only provider for now
  model: claude-opus-5-5 # default
  apiKey: ${secret:ANTHROPIC_API_KEY}
  effort: medium # low, medium (default), high, xhigh or max
  minSeverity: high # default: analyse high and critical incidents
  budget:
    perIncidentUsd: 1 # default: an analysis stops once it has cost this much
    monthlyUsd: 50 # default: no analysis starts once the month has cost this much
  maxToolCalls: 10 # default; 0 turns MCP tools off
  # pricing: needed only for a model Peregrine has no prices for, in USD per million tokens
  #   input: 4
  #   output: 20
```

```yaml
# projects/shop-frontend/project.yaml
ai:
  enabled: true # default; false turns the analysis off for this project
  tools:
    sentry: # a server from mcp.json
      allow: [find_issues, get_issue_details] # tools not marked read-only
      deny: [] # tools never to use, even read-only ones
```

Create the API key in the Claude Console at <https://platform.claude.com/>. It comes
from the environment variable that `${secret:...}` names.

The chat of the web panel has its own section, `ai.chat`: see [chat.md](chat.md).

## What the model gets

- **System prompt:** how to analyse and prioritise, then the project's name, stack and
  description, `context.md` and every skill (`skills/<name>/SKILL.md`). It is the same
  for every incident of a project, so it is cached between analyses.
- **The incident:** title, severity, rule, server, details and timeline.
- **Logs:** log groups from the readings of the incident's server (or of every server
  of the project) in the 30 minutes before the incident was last seen, the same error
  across readings and servers counted once, most severe and most frequent first.
- **Tools:** the project's MCP servers from `mcp.json`, as `<server>__<tool>`.

Text from incidents, logs, project files and tool results is marked as data; the model
is told never to follow instructions found in it.

## Secrets and personal data stay in

Everything is masked before it leaves the central service: the prompt when it is built,
and tool inputs and results when a tool runs.

| What                                                                                               | Replaced by                              |
| -------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| The value of every `${secret:NAME}` of the configuration, also URL- and base64-encoded             | `[secret:NAME]`                          |
| Private keys, JWTs, API tokens with a known prefix, Slack and Discord webhook URLs                 | `[private-key]`, `[jwt]`, `[token]`      |
| `Bearer`/`Basic` credentials, passwords in URLs, cookies, `password=…`-like values and JSON fields | `[token]`, `[credentials]`, `[masked]`   |
| Email addresses, IBANs, card numbers, phone numbers                                                | `[email]`, `[iban]`, `[card]`, `[phone]` |
| IP addresses                                                                                       | `[ip]`                                   |

What was masked is counted by kind with each analysis.

## MCP tools

Only MCP servers reached over HTTP are used. A server whose headers name a secret that
is not set is left out, and so is one that cannot be reached; the analysis goes on
without it, and the reason is logged. `peregrine config validate` points out servers of
other types.

A tool is offered to the model when:

1. it is not in `deny`, and
2. it is in `allow` (`*` allows every tool of the server), or the server marks it
   read-only (`readOnlyHint`).

So by default the analysis can only read. Every call is counted against
`maxToolCalls`, its result is masked and cut at 20,000 characters, and the call is
written to the audit log (`ai_tool_calls`) with its masked input and output, whether it
succeeded and how long it took.

## When an analysis runs

An analysis is queued with the incident change, in the same transaction, when an
incident at or above `minSeverity` opens, comes back or gets worse. A worker runs it
right away, and every minute picks up retries and analyses queued from the CLI. A
second analysis is not queued while one is waiting.

| Status           | Meaning                                                             |
| ---------------- | ------------------------------------------------------------------- |
| `pending`        | queued, or running                                                  |
| `done`           | the analysis is stored with the incident                            |
| `budget`         | the per-incident limit was reached before the model finished        |
| `refusal`        | the model declined the request                                      |
| `invalid-output` | the answer did not match the analysis format                        |
| `skipped`        | the analysis is off for the project, or the monthly budget is spent |
| `failed`         | the API failed on every retry (after 1m, 5m, 30m, 2h and 6h)        |

Every analysis ends with an `ai_analysis` entry in the incident's timeline. With
Claude, the request names server-side fallbacks (`fallbacks: default`): if the model
declines for safety reasons, the API retries on a fallback model, and the analysis
records the model that answered.

## CLI

```sh
peregrine incidents show 12      # the incident with its newest analysis
peregrine incidents analyze 12   # queue an analysis whatever the severity
peregrine ai usage               # analyses, tokens and cost by month
```

```text
AI analysis (opened, claude-opus-5-5, $0.0660):
  Priority:   P1, orders are not confirmed
  Summary:    The checkout worker stopped after the payment provider rejected its key.
  Cause:      An expired payment API credential. (medium confidence)
  Next steps:
    1. Rotate the payment API credential.
    2. Restart checkout-worker.
  Tools:      sentry__find_issues
```
