# Deployment

Peregrine runs from two repositories:

| Repository                    | What it holds                                                    | How it ships                                                      |
| ----------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------- |
| `peregrine` (this one)        | The engine: central service, web panel, CLI                      | Container images on GitHub Container Registry, built by CI        |
| Your configuration repository | Projects, people and roles, channels, rules, skills, MCP servers | Validated in every pull request, copied to the server after merge |

## Images

CI publishes two images on every push to `main` and on every release tag `v*.*.*`:

| Image                                  | Contents                     | Port |
| -------------------------------------- | ---------------------------- | ---- |
| `ghcr.io/piotrgodycki/peregrine`       | Central service (`apps/api`) | 3000 |
| `ghcr.io/piotrgodycki/peregrine-panel` | Web panel (`apps/panel`)     | 3001 |

Tags: `edge` follows `main`, `sha-<commit>` pins a commit, and a release `v1.2.3` is
tagged `1.2.3`, `1.2` and `latest`.

## Server

The template in [`deploy/`](../deploy) runs the API, the panel, PostgreSQL and Redis with
Docker Compose. On the server:

```sh
sudo mkdir -p /opt/peregrine && cd /opt/peregrine
# Copy deploy/compose.yml, deploy/initdb/ and deploy/.env.example from this repository.
cp .env.example .env    # set POSTGRES_PASSWORD, PANEL_DB_PASSWORD and your secrets
mkdir config            # filled by the configuration repository's deploy workflow
docker compose up -d
```

- `.env` holds the database passwords and the values of every `${secret:NAME}` that your
  configuration references, under the same names. It never leaves the server.
- `initdb/10-panel-role.sh` runs once, when the database volume is created, and creates
  the read-only `peregrine_panel` role the panel connects with.
- The API and the panel listen on `127.0.0.1` only. Put a reverse proxy with HTTPS in front
  of them (Caddy, nginx, Traefik) and expose the paths you need: `/v1/ingest` for agents,
  `/mcp` for AI apps, `/oauth/` and `/.well-known/oauth-` for signing in from them,
  `/v1/integrations/jira/webhook` for Jira, and the panel.
- `PUBLIC_URL` in `.env` is the HTTPS address of that proxy. It turns on signing in from
  Claude, ChatGPT and other AI apps (see [mcp.md](mcp.md#signing-in-from-an-ai-app)).
- Database migrations run when the API starts.

With Caddy, which gets the HTTPS certificate itself, one host can serve both:

```caddyfile
peregrine.example.com {
	@api path /v1/ingest /mcp /oauth/* /.well-known/oauth-* /v1/integrations/jira/webhook
	reverse_proxy @api 127.0.0.1:3000
	reverse_proxy 127.0.0.1:3001
}
```

## Configuration deploys

The configuration repository's workflow (`.github/workflows/deploy.yml`) runs after the
validation of a commit on `main` succeeds:

1. Copies the repository to `<path>/config` on the server over SSH (into a new directory,
   then swapped in, so the API never reads a half-copied tree).
2. Writes `<path>/config.env` with `CONFIG_COMMIT=<commit>`.
3. Recreates the `api` service. On start the API validates the configuration, applies it
   to the database and records the commit, which the panel shows under Configuration.

The workflow ships only commits that passed validation. If the API still refuses the
configuration on start (for example a `${secret:NAME}` with no value in `.env`), it logs
why and restarts until it is fixed: the workflow waits up to two minutes for the API
container to become healthy and fails otherwise. Add the missing value or revert the commit, and check
`docker compose logs api`.

It needs these settings in the configuration repository (Settings → Secrets and
variables → Actions):

| Kind     | Name                 | Value                                                     |
| -------- | -------------------- | --------------------------------------------------------- |
| Variable | `DEPLOY_HOST`        | Server host name. While it is empty, deploys are skipped. |
| Variable | `DEPLOY_USER`        | SSH user that may run `docker compose` in the deploy path |
| Variable | `DEPLOY_PATH`        | Deploy path, e.g. `/opt/peregrine`                        |
| Secret   | `DEPLOY_SSH_KEY`     | Private key of a deploy-only SSH key pair                 |
| Secret   | `DEPLOY_KNOWN_HOSTS` | The server's line from `ssh-keyscan <host>`               |

## Updating Peregrine

Set `PEREGRINE_VERSION` in `.env` to a release (or keep `edge`) and run
`docker compose pull && docker compose up -d`.
