# Peregrine

[![CI](https://github.com/piotrgodycki/peregrine/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/piotrgodycki/peregrine/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-1b5e87?labelColor=17303f)](LICENSE)
[![Status: early development](https://img.shields.io/badge/status-early%20development-f2b21b?labelColor=17303f)](#peregrine)
[![Node.js 22.12+](https://img.shields.io/badge/node-22.12%2B-1b5e87?labelColor=17303f&logo=nodedotjs&logoColor=white)](.nvmrc)
[![TypeScript strict](https://img.shields.io/badge/TypeScript-strict-1b5e87?labelColor=17303f&logo=typescript&logoColor=white)](tsconfig.base.json)
[![NestJS](https://img.shields.io/badge/NestJS-Fastify-1b5e87?labelColor=17303f&logo=nestjs&logoColor=white)](apps/api)
[![MCP server](https://img.shields.io/badge/MCP-server-1b5e87?labelColor=17303f&logo=modelcontextprotocol&logoColor=white)](docs/mcp.md)
[![Docker images on GHCR](https://img.shields.io/badge/docker-ghcr.io-1b5e87?labelColor=17303f&logo=docker&logoColor=white)](docs/deployment.md)

Self-hosted monitoring for agencies and teams that run many web projects at once.
Peregrine keeps an up-to-date inventory of what runs where, matches it against
vulnerability feeds, turns logs and metrics into deduplicated incidents, and routes
each incident to the person who owns the project.

> **Status:** early development. The pieces below are being built step by step;
> today there is the service skeleton, the configuration format with its validator,
> the database with configuration sync, ingest of agent readings with an agent
> simulator, the inventory with events derived from readings, vulnerability
> findings from OSV, incidents opened by rules, Slack, Discord and email notifications to the
> owners, Jira issues that follow each incident, AI analysis of incidents with the project's
> context, skills and read-only MCP tools, an MCP server for Claude Code, a monthly report
> and a read-only web panel.

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/architecture-dark.png" />
  <img
    src="docs/assets/architecture-light.png"
    alt="Peregrine architecture: agents on your servers push readings to the central service, which keeps the inventory, matches vulnerabilities, evaluates rules and opens incidents. Owners are told on Slack, Discord and by email, Jira gets an issue per incident, and people reach the service through the read-only web panel or the MCP server from their own AI tool. Configuration comes from a private repository."
    width="100%"
  />
</picture>

- **Agents** on your servers send versions, process state, log excerpts and resource
  usage to the central service.
- **The central service** (this repository) stores readings, keeps the inventory,
  evaluates rules, opens incidents and sends notifications.
- **People** see their projects in the read-only web panel, and reach incidents, logs and
  project skills from their own AI tool through the MCP server.
- **Configuration is code.** Projects, people and their roles, channels, rules,
  AI skills and MCP servers live in a separate, private configuration repository.
  Changes go through pull requests and are deployed on merge.

## Repository layout

| Path                       | Contents                                                                              |
| -------------------------- | ------------------------------------------------------------------------------------- |
| `apps/api`                 | Central service (NestJS on Fastify, TypeScript)                                       |
| `apps/panel`               | Read-only web panel (Next.js)                                                         |
| `packages/schema`          | Shared contracts: configuration format and agent reading                              |
| `packages/config`          | Loading and validating a configuration repository                                     |
| `packages/ai`              | AI analysis: masking, the provider interface with Claude, MCP tools                   |
| `packages/db`              | Database schema, migrations, configuration sync, agent tokens                         |
| `packages/jira`            | Jira Cloud client, Atlassian Document Format, webhook verification                    |
| `packages/notifications`   | Who is told about an incident, the message, and the email, Slack and Discord channels |
| `packages/rules`           | Rule engine: metrics from readings and conditions that open incidents                 |
| `packages/vulnerabilities` | OSV client, advisory parsing, CVSS severity                                           |
| `packages/cli`             | `peregrine` CLI: configuration, tokens, inventory, vulnerabilities, incidents         |
| `packages/simulator`       | `peregrine-simulator`: sends readings as a Node, AEM or WP agent                      |

## Quick start

Requirements: Node.js 22.12+, pnpm 10, Docker.

```sh
pnpm install
cp .env.example .env
docker compose up -d postgres redis
pnpm dev
curl http://localhost:3000/health
```

Or run the whole stack in containers:

```sh
docker compose up --build
```

## Configuration

Projects, people, roles, channels, rules, AI skills and MCP servers are defined as files
in a configuration repository. See [docs/configuration.md](docs/configuration.md) and the
example in [`examples/config`](examples/config).

```sh
pnpm build
node packages/cli/dist/main.js config validate examples/config
```

## Sending readings

Until the agent is released, the simulator plays its part. Issue a token for a server
from the configuration and send readings with it:

```sh
pnpm build
export DATABASE_URL=postgresql://peregrine:peregrine@localhost:5432/peregrine
export PEREGRINE_TOKEN=$(node packages/cli/dist/main.js agent token create shop-frontend web-1 --json | jq -r .token)
node packages/simulator/dist/main.js --profile node --scenario degraded --count 0
```

See [docs/ingest.md](docs/ingest.md) for the reading format, tokens and limits.

Each reading updates the server's inventory. Ask where a component runs, or what
changed:

```sh
node packages/cli/dist/main.js inventory find next --below 15.2.0
node packages/cli/dist/main.js events --since 24h
```

See [docs/inventory.md](docs/inventory.md) for PURLs, events and silent agents.

The API checks the inventory against [OSV](https://osv.dev) (GitHub Advisories
included) every 6 hours and shortly after an inventory changes. List what is affected,
or scan right away:

```sh
node packages/cli/dist/main.js vulnerabilities list --severity high
node packages/cli/dist/main.js vulnerabilities scan
```

See [docs/vulnerabilities.md](docs/vulnerabilities.md) for sources, severity and jobs.

Rules from the configuration turn readings, silent agents and findings into incidents,
one per problem however often it is reported:

```sh
node packages/cli/dist/main.js incidents list
node packages/cli/dist/main.js incidents ack 3 --by anna
```

See [docs/incidents.md](docs/incidents.md) for rule types, metrics and the incident lifecycle.

The owners in the roles a rule names get a mention in the project's Slack or Discord
channel, and an email for critical incidents (or every incident when the project has no
chat channel), when its incident opens, comes back, gets worse or is resolved:

```sh
node packages/cli/dist/main.js notifications
```

See [docs/notifications.md](docs/notifications.md) for routing, timing and retries.

Projects mapped to Jira get an issue per incident. An issue moved to Done is checked
against the next reading, and reopened if the problem is still there:

```sh
node packages/cli/dist/main.js jira
```

See [docs/jira.md](docs/jira.md) for the mapping, the webhook and the issue lifecycle.

With an `ai` section in `peregrine.yaml`, severe incidents get an analysis: a summary,
the probable cause, a priority and next steps, grounded in the project's `context.md`,
skills and read-only MCP tools. Secrets and personal data are masked before anything
leaves the central service, and each analysis stops at a cost limit:

```sh
node packages/cli/dist/main.js incidents show 1
node packages/cli/dist/main.js ai usage
```

See [docs/ai.md](docs/ai.md) for the settings, masking, tool rules and budgets.

People can also ask about their projects in plain language in the web panel's
[chat](docs/chat.md).

Peregrine is also an MCP server. One command connects Claude Code in a project's
repository to Peregrine and to the project's own MCP servers, so a fix starts from the
incident, its logs, its analysis and the project's skills:

```sh
node packages/cli/dist/main.js person token create anna
node packages/cli/dist/main.js dev setup shop-frontend --config examples/config --url http://localhost:3000 --skills
```

See [docs/mcp.md](docs/mcp.md) for the tools, tokens and setup.

On the 1st of each month the people in `reports.recipients` get a report by email:
incidents and reaction times per project, open vulnerabilities, outdated versions and
AI costs:

```sh
node packages/cli/dist/main.js report 2026-12 --config examples/config
```

See [docs/reports.md](docs/reports.md) for the contents and the schedule.

## Web panel

A read-only view of projects with their owners, servers and agent status, inventory,
vulnerabilities, incidents and the deployed configuration commit. People sign in with
their person token; changes still go through pull requests to the configuration
repository.

```sh
pnpm --filter @peregrine/panel run dev   # http://localhost:3001
```

See [docs/panel.md](docs/panel.md) for the pages, sign-in and a read-only database role.

## Deployment

CI publishes container images of the API and the panel to GitHub Container Registry
(`ghcr.io/piotrgodycki/peregrine`, `ghcr.io/piotrgodycki/peregrine-panel`). The
[`deploy/`](deploy) template runs them with PostgreSQL and Redis, and the configuration
repository ships its validated commits to the server after merge. See
[docs/deployment.md](docs/deployment.md).

## Development

```sh
pnpm lint        # ESLint with type-aware rules
pnpm typecheck   # TypeScript in strict mode
pnpm test        # Vitest
pnpm build       # compile all packages
pnpm format      # Prettier
```

See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request, and
[SECURITY.md](SECURITY.md) to report a vulnerability.

## License

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE).
