# Instructions for AI coding agents

For AI agents that change the code in this repository, such as Claude Code. Setup, checks
and conventions are in [CONTRIBUTING.md](CONTRIBUTING.md).

"Agent" has two meanings in this project. The **Peregrine agents** that run on servers and
send readings are something else: each has its own token
([docs/ingest.md](docs/ingest.md)) and never uses the keys described here.

## Test keys

`.env.agents` holds test keys, so an agent can run Peregrine with real integrations
without access to anyone's real keys. Only
[`.env.agents.example`](.env.agents.example), which has the names without the keys, is
committed.

| Variable                                                                                             | What it is for                                             |
| ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `ANTHROPIC_API_KEY`                                                                                  | AI analysis of incidents and the panel's chat              |
| `SLACK_WEBHOOK_SHOP`, `DISCORD_WEBHOOK_SHOP`, `DISCORD_WEBHOOK_CORPORATE`, `DISCORD_WEBHOOK_REPORTS` | Notifications and the monthly report, to a test channel    |
| `GITHUB_MCP_TOKEN`                                                                                   | The GitHub MCP server used by the analysis                 |
| `JIRA_API_TOKEN`, `JIRA_WEBHOOK_SECRET`, `SMTP_PASSWORD`                                             | Jira and email, only with a test configuration of your own |

### Running with them

```sh
docker compose up -d postgres redis
pnpm dev:agents
```

`pnpm dev:agents` starts the API with `.env.agents` and never reads `.env`. It does not
watch files, so restart it after a change. Do not use `pnpm dev`: it loads `.env`. For the panel or the CLI, load the file in a subshell:

```sh
(set -a; . ./.env.agents; set +a; pnpm --filter @peregrine/panel run dev)
```

### In the cloud

A cloud session starts from a fresh clone, so `.env.agents` is not there. The same names
are set as environment variables of the cloud environment instead, and `pnpm dev:agents`
works without the file. `DATABASE_URL`, `REDIS_URL` and `CONFIG_DIR` are needed too, with
the values from `.env.agents.example`; when they are missing, run
`cp .env.agents.example .env.agents`. Variables that are already set win over the file.

The network policy of the environment must also allow the service, for example
`discord.com` or `hooks.slack.com`.

### Rules

- Use only the keys from `.env.agents` or the cloud environment. Never open, copy or load
  `.env`, `deploy/.env` or keys from anywhere else.
- Never print a key or put one in code, tests, logs, commits, issues or pull requests.
  This repository is public.
- Unit tests need no keys. Use fakes in tests, and the test keys only to try something in
  the running service.
- When a key is missing, do not look for another one. Do the rest of the work, and say
  which variable is missing and what you could not check.
- A new `${secret:NAME}` in `examples/config` also gets a line in `.env.example` and
  `.env.agents.example`.

## Setting up the keys (for maintainers)

1. `cp .env.agents.example .env.agents` and uncomment and fill in the services
   you want agents to test.
2. Create every key for this purpose only: smallest scope, a spending limit where the
   service has one, a test channel or repository. Revoke it when it leaks or is no longer
   needed.
3. For cloud sessions, add the same names to the environment variables of the cloud
   environment. New sessions pick them up. Anyone who can use that environment can read
   them.
4. Keep the real `.env` away from the place where agents work.
   [`.claude/settings.json`](.claude/settings.json) stops Claude Code from opening it
   with its file tools and common shell commands, but not a script that reads it, and
   other agents ignore that file.
