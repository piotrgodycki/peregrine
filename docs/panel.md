# Web panel

`apps/panel` is a read-only web view of what Peregrine knows. It has no forms that change
anything: projects, people, owners and rules change only through a pull request to the
configuration repository, which is deployed on merge. The chat's conversations are the one
thing people create here; the central service stores them, not the panel.

| Page                                  | What it shows                                                                                               |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `/`                                   | Open incidents, then every project with its last 30 days, agents and owners, those in the worst state first |
| `/projects/<id>`                      | The project's last 30 days, open incidents, and servers with their load over 24 hours                       |
| `/projects/<id>?view=vulnerabilities` | Known vulnerabilities, each once with the servers it affects and the version that fixes it                  |
| `/projects/<id>?view=components`      | What each server runs, side by side, with versions that differ or are vulnerable marked                     |
| `/projects/<id>?view=activity`        | The newest changes on the servers: versions, processes, agents                                              |
| `/incidents`                          | Incidents, filtered by status (unresolved, resolved, all) and by project                                    |
| `/incidents/<id>`                     | The latest AI analysis, what was found, the timeline and the Jira issue                                     |
| `/chat`                               | A chat with the AI about the projects, when it is turned on (see [chat.md](chat.md))                        |
| `/config`                             | The history of configuration deployments with what each one changed; the first runs now                     |

In a project's last 30 days each bar is a day (in UTC), as tall as the most severe incident
that was unresolved on it. Other times are in the reader's own time zone.

The panel follows the system's light or dark setting; the switch in the sidebar overrides it
and is kept in a cookie in that browser.

Every page is limited to the projects the person owns or views, or shows all of them with
`access: all` (see [configuration.md](configuration.md#who-sees-a-project)).

## Signing in

People sign in with their person token, the same one Claude Code uses for the
[MCP server](mcp.md):

```sh
peregrine person token create anna
```

The token is kept in an HTTP-only, `SameSite=Lax` cookie for 12 hours and checked against
the database on every request. Revoking the token (`peregrine person token revoke`) or
removing the person from `people.yaml` ends access at once. Signing in to the panel does
not update the token's "last used" time, because the panel never writes.

## Running it

```sh
export DATABASE_URL=postgresql://peregrine:peregrine@localhost:5432/peregrine
pnpm --filter @peregrine/panel run dev     # http://localhost:3001
```

`next dev` reads `.env` from `apps/panel`, not from the repository root, so export the
variables or copy them there. Without HTTPS in development, sign in at
`http://localhost:3001`: browsers accept Secure cookies on `localhost`.

or with the rest of the stack:

```sh
docker compose up --build                  # panel on http://localhost:3001
```

The image is a target of the main `Dockerfile`:

```sh
docker build --target panel -t peregrine-panel .
```

| Variable              | Default        | Meaning                                                                                                |
| --------------------- | -------------- | ------------------------------------------------------------------------------------------------------ |
| `PANEL_DATABASE_URL`  | `DATABASE_URL` | PostgreSQL connection. The panel only runs `SELECT`, so use a role without write privileges.           |
| `PEREGRINE_API_URL`   | not set        | Address of the central service, for the [chat](chat.md). Without it there is no chat.                  |
| `PANEL_COOKIE_SECURE` | `true`         | Session cookies are sent over HTTPS only. Set `false` only for plain HTTP on a local, trusted network. |
| `PORT`                | `3001`         | Port the panel listens on                                                                              |

A read-only role for the panel, created as the role that owns the tables (the one the
central service migrates with), so that tables added by later migrations are readable too:

```sql
create role peregrine_panel login password '…';
grant connect on database peregrine to peregrine_panel;
grant usage on schema public to peregrine_panel;
grant select on all tables in schema public to peregrine_panel;
alter default privileges in schema public grant select on tables to peregrine_panel;
```

Every page is sent with headers that forbid framing it, posting its forms elsewhere and
telling other sites its URLs.

Put the panel behind HTTPS (a reverse proxy or your platform's load balancer) before
exposing it outside your network.
