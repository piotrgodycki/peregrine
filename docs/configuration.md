# Configuration as code

Peregrine reads its configuration from a separate repository, usually private. Projects,
people and their roles, notification channels, rules, AI skills and MCP servers are all
files in that repository. Changes go through pull requests: CI validates them and the
merged state is deployed to Peregrine.

A complete working example lives in [`examples/config`](../examples/config).

## Layout

```text
peregrine-config/
  peregrine.yaml            # organization, roles, channels, integrations, AI, reports
  people.yaml               # people who own projects or receive notifications
  rules.yaml                # default rules for every project (optional)
  projects/
    <project-id>/           # the directory name is the project id
      project.yaml          # servers, owners by role, viewers, channels, Jira mapping, AI tool rules
      rules.yaml            # project-only rules and overrides of the defaults (optional)
      mcp.json              # MCP servers for incident analysis (optional)
      context.md            # what the AI should know about the project (optional)
      skills/<name>/SKILL.md  # Claude skills for diagnosing and fixing issues (optional)
```

How the AI analysis uses `mcp.json`, `context.md` and skills is described in
[ai.md](ai.md).

Every YAML file starts with `version: 1`. Unknown fields are rejected, so a typo such as
`onwers` fails validation instead of being silently ignored.

## Secrets

Configuration never contains credentials. Fields that need one take a reference:

```yaml
notifications:
  slack:
    webhook: ${secret:SLACK_WEBHOOK_SHOP}
  discord:
    webhook: ${secret:DISCORD_WEBHOOK_SHOP}
```

Peregrine resolves `${secret:NAME}` from its environment at runtime, so the values live in
GitHub Secrets, a secret manager or the server's environment. References also work inside
longer strings, for example `"Authorization": "Bearer ${secret:GITHUB_MCP_TOKEN}"` in
`mcp.json`. Credential-like keys in `mcp.json` (`token`, `password`, `Authorization`, …)
that hold a literal value fail validation.

## Who sees a project

In the web panel, the chat and Peregrine's MCP server a person sees only their projects:

| Person                              | Sees          | Is told about incidents   |
| ----------------------------------- | ------------- | ------------------------- |
| under `owners` in `project.yaml`    | the project   | yes, by role              |
| under `viewers` in `project.yaml`   | the project   | no                        |
| with `access: all` in `people.yaml` | every project | only where they are owner |
| none of these                       | no project    | no                        |

```yaml
# people.yaml
people:
  - id: ola
    name: Aleksandra Wiśniewska
    email: ola@example.com
    access: all # default: assigned, the projects she owns or views
```

```yaml
# projects/corporate-site/project.yaml
viewers: [anna]
```

A project someone does not see looks like one that does not exist. Changes to people in the
deployment history are shown only with `access: all`. A change applies once the
configuration is deployed. The CLI works with the database's own credentials and is not
limited.

## Rules

`rules.yaml` at the root defines defaults for every project. A project's own `rules.yaml`
can add rules under `rules` and adjust defaults under `overrides`:

```yaml
version: 1
rules:
  - id: checkout-queue-stopped
    type: process
    process: checkout-worker
    severity: critical
overrides:
  - id: high-cpu
    value: 75 # stricter threshold for this project
  - id: disk-almost-full
    enabled: false # switched off for this project
```

Rule types: `threshold`, `heartbeat`, `process`, `vulnerability` and `cost`. An override
may change `severity`, `enabled` and the fields of its rule type, such as `value` and `for`
for a threshold. See [incidents](incidents.md) for what each rule checks.

`notify` names the owner roles told about a rule's incidents; see
[notifications](notifications.md).

A resolved incident whose problem comes back within `incidents.reopenWithin` is reopened
instead of a new one being opened:

```yaml
# peregrine.yaml
incidents:
  reopenWithin: 24h # default
```

## Validation

```sh
peregrine config validate path/to/peregrine-config
```

The command checks each file against its schema and the references between files:
owners and viewers must exist in `people.yaml`, roles must be listed in `peregrine.yaml`, Jira and
email must be configured before projects use them, overrides must point at existing
rules, and every skill needs `SKILL.md` with a name and description. Errors point at the
file, line and column:

```text
projects/shop/project.yaml:17:20  error  person "marek" is not in people.yaml (owners.frontend[1])
✗ 1 error, 0 warnings
```

Options:

| Option               | Effect                                                           |
| -------------------- | ---------------------------------------------------------------- |
| `--secrets-from-env` | Also fail when a referenced secret is not set in the environment |
| `--strict`           | Fail on warnings too, e.g. an owner without a Slack member ID    |
| `--json`             | Print the result as JSON                                         |

## Deploying

Peregrine reads the configuration directory given in `CONFIG_DIR` when it starts. Before it
accepts requests it:

1. applies pending database migrations,
2. validates the configuration and refuses to start if it has errors,
3. syncs people, projects, servers, hosted platforms, owners and viewers into the database, and logs
   what changed.

Rules, MCP servers, skills and `context.md` are read from the configuration directly; only
entities that monitoring data refers to are stored in the database. Anything removed from
the configuration is archived, not deleted, so incidents and readings keep their history;
adding it back restores it. Each sync is recorded with the commit from `CONFIG_COMMIT`, and
`GET /health/ready` shows the configuration currently deployed.

### Previewing a deploy

`peregrine config plan` compares a configuration with the database and prints what a
deploy would change, without changing anything:

```text
$ peregrine config plan --database-url postgresql://…
~ project  shop-frontend
    name: "Shop frontend" → "Online shop"
- server  shop-frontend/staging (archived, history kept)
+ owner  ola becomes frontend of shop-frontend

Plan: 1 to add, 1 to change, 1 to archive or remove.
```

The URL can also come from `DATABASE_URL`. Use `--json` for machine-readable output, for
example to post the plan as a pull request comment.

## Editor support

JSON Schema files for every configuration file are published in
[`packages/schema/json-schema`](../packages/schema/json-schema). Editors with the YAML
language server (VS Code's YAML extension, JetBrains IDEs) pick them up from the first line
of each file:

```yaml
# yaml-language-server: $schema=https://raw.githubusercontent.com/piotrgodycki/peregrine/main/packages/schema/json-schema/project.schema.json
```
