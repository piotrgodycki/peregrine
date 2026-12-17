# Configuration as code

Peregrine reads its configuration from a separate repository, usually private. Projects,
people and their roles, notification channels, rules, AI skills and MCP servers are all
files in that repository. Changes go through pull requests: CI validates them and the
merged state is deployed to Peregrine.

A complete working example lives in [`examples/config`](../examples/config).

## Layout

```text
peregrine-config/
  peregrine.yaml            # organization, roles, channels, integrations
  people.yaml               # people who own projects or receive notifications
  rules.yaml                # default rules for every project (optional)
  projects/
    <project-id>/           # the directory name is the project id
      project.yaml          # servers, owners by role, Teams channel, Jira mapping
      rules.yaml            # project-only rules and overrides of the defaults (optional)
      mcp.json              # MCP servers for incident analysis (optional)
      context.md            # what the AI should know about the project (optional)
      skills/<name>/SKILL.md  # Claude skills for diagnosing and fixing issues (optional)
```

Every YAML file starts with `version: 1`. Unknown fields are rejected, so a typo such as
`onwers` fails validation instead of being silently ignored.

## Secrets

Configuration never contains credentials. Fields that need one take a reference:

```yaml
notifications:
  teams:
    webhook: ${secret:TEAMS_WEBHOOK_SHOP}
```

Peregrine resolves `${secret:NAME}` from its environment at runtime, so the values live in
GitHub Secrets, a secret manager or the server's environment. References also work inside
longer strings, for example `"Authorization": "Bearer ${secret:GITHUB_MCP_TOKEN}"` in
`mcp.json`. Credential-like keys in `mcp.json` (`token`, `password`, `Authorization`, …)
that hold a literal value fail validation.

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
for a threshold.

## Validation

```sh
peregrine config validate path/to/peregrine-config
```

The command checks each file against its schema and the references between files:
owners must exist in `people.yaml`, roles must be listed in `peregrine.yaml`, Jira and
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
| `--strict`           | Fail on warnings too, e.g. an owner without a Teams UPN          |
| `--json`             | Print the result as JSON                                         |

## Editor support

JSON Schema files for every configuration file are published in
[`packages/schema/json-schema`](../packages/schema/json-schema). Editors with the YAML
language server (VS Code's YAML extension, JetBrains IDEs) pick them up from the first line
of each file:

```yaml
# yaml-language-server: $schema=https://raw.githubusercontent.com/piotrgodycki/peregrine/main/packages/schema/json-schema/project.schema.json
```
