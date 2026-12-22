# MCP server

Peregrine is an MCP server, so Claude Code (or any MCP client) can see incidents and
fix them with the same context and tools the AI analysis used: the project's
`context.md`, skills and MCP servers.

## Tools

| Tool                   | What it returns or does                                                                                |
| ---------------------- | ------------------------------------------------------------------------------------------------------ |
| `list_projects`        | Projects with their owners' names, reporting servers and open incidents by severity                    |
| `list_incidents`       | Incidents by project and status, most severe and most recent first (default: open and acknowledged)    |
| `get_incident`         | One incident with details, timeline, Jira issue, newest AI analysis and the log groups from before it  |
| `get_incident_trend`   | Incidents opened by severity or project, and resolved, per day, week or month                          |
| `get_server_load`      | CPU, memory and fullest disk of a project's servers over the last hours, up to a month                 |
| `get_project`          | Description, stack, servers, owners by role, MCP servers, skills and `context.md` of a project         |
| `get_skill`            | The full `SKILL.md` of one of the project's skills                                                     |
| `get_inventory`        | Each server's agent status, its components with versions, and open vulnerability findings              |
| `list_vulnerabilities` | Open vulnerability findings by project and severity, with the versions that fix them                   |
| `find_component`       | Where a package, runtime or service runs across projects, optionally in a version range                |
| `acknowledge_incident` | Marks an open incident as acknowledged by the person of the token; the only tool that changes anything |

Results are masked like everything else that goes to a model: values of the
configuration's `${secret:NAME}`, credentials and personal data are replaced (see
[ai.md](ai.md#secrets-and-personal-data-stay-in)).

## Access

The server is at `POST /mcp` on the central service (Streamable HTTP, without sessions).
Each person uses their own token:

```sh
peregrine person token create anna     # shown once
peregrine person token list
peregrine person token revoke pgp_AbCdEfGh
```

Every tool is limited to the projects the person owns or views, or all of them with
`access: all` (see [configuration.md](configuration.md#who-sees-a-project)). Any other
project or incident is answered as if it did not exist.

A token stops working when it is revoked or when its person is removed from
`people.yaml`. Acknowledging an incident records the token's person.

## Claude Code

In the project's code repository:

```sh
export PEREGRINE_URL=https://peregrine.example.com
peregrine dev setup shop-frontend --config ../peregrine-config --skills
```

This writes `.mcp.json` with Peregrine's server and the project's servers from
`mcp.json`, and with `--skills` copies the project's skills to `.claude/skills`.
Secrets stay out of the file: `${secret:GITHUB_MCP_TOKEN}` becomes `${GITHUB_MCP_TOKEN}`,
which Claude Code reads from the environment. Servers already in `.mcp.json` under other
names are kept.

```sh
export PEREGRINE_MCP_TOKEN=pgp_...   # from peregrine person token create
export GITHUB_MCP_TOKEN=...
claude
```

Then ask, for example, "What is open on shop-frontend? Take the newest incident and fix it."
