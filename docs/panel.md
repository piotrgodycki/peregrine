# Web panel

`apps/panel` is a read-only web view of what Peregrine knows. It has no forms that change
anything: projects, people, owners and rules change only through a pull request to the
configuration repository, which is deployed on merge. The chat's conversations are the one
thing people create here; the central service stores them, not the panel.

| Page              | What it shows                                                                              |
| ----------------- | ------------------------------------------------------------------------------------------ |
| `/`               | Projects with their owners by role, agent status, open incidents and the deployed commit   |
| `/projects/<id>`  | Servers with agent status and last reading, open incidents, vulnerabilities and inventory  |
| `/incidents`      | Incidents, filtered by status (unresolved, resolved, all) and by project                   |
| `/incidents/<id>` | Details, the Jira issue, the latest AI analysis and the timeline                           |
| `/chat`           | A chat with the AI about the projects, when it is turned on (see [chat.md](chat.md))       |
| `/config`         | The running configuration commit and the history of deployments with what each one changed |

Every page is limited to the projects the person owns or views, or shows all of them with
`access: all` (see [configuration.md](configuration.md#who-sees-a-project)).

## Signing in

People sign in with their person token, the same one they connect their AI app to the
[MCP server](mcp.md) with:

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
