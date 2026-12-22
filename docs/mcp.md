# MCP server

Peregrine is an MCP server, so people can ask about their projects in the AI app they
already use: Claude, ChatGPT, Codex, GitHub Copilot or any other MCP client. Each person
works on their own subscription, and Peregrine needs no AI API key for it. Developers can
also fix an incident with the project's `context.md`, skills and MCP servers at hand.

| App                                        | How it connects                             | Section                           |
| ------------------------------------------ | ------------------------------------------- | --------------------------------- |
| Claude (web, desktop, mobile)              | Custom connector, sign-in                   | [Claude](#claude)                 |
| ChatGPT                                    | Custom MCP server, sign-in                  | [ChatGPT](#chatgpt)               |
| Codex                                      | Sign-in or person token                     | [Codex](#codex)                   |
| GitHub Copilot in VS Code, and Copilot CLI | Sign-in in VS Code, person token in the CLI | [GitHub Copilot](#github-copilot) |
| Claude Code                                | Person token, set up by `dev setup`         | [Claude Code](#claude-code)       |

## Tools

| Tool                   | What it returns or does                                                                                |
| ---------------------- | ------------------------------------------------------------------------------------------------------ |
| `list_projects`        | Projects with their owners' names, reporting servers and open incidents by severity                    |
| `list_incidents`       | Incidents by project and status, most severe and most recent first (default: open and acknowledged)    |
| `get_incident`         | One incident with details, timeline, Jira issue, newest AI analysis and the log groups from before it  |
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
Each person has their own person token, the one they also sign in to the web panel with:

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

## Signing in from an AI app

Apps in the cloud cannot be given a header with a token, so Peregrine also supports the
sign-in of the MCP specification (OAuth 2.1 with PKCE and dynamic client registration).
Turn it on by telling the central service its public address:

```sh
# .env on the server
PUBLIC_URL=https://peregrine.example.com
```

It must be HTTPS on port 443, with only the scheme and host. Claude and ChatGPT connect from
their own servers, so `/mcp`, `/oauth/` and `/.well-known/oauth-` on that host must be
reachable from the internet (see [deployment.md](deployment.md#server)).

The person adds `https://peregrine.example.com/mcp` in their app. A page of Peregrine opens,
says which app is asking and takes their person token. The app gets tokens of its own and
never sees the person token:

- The connection has the person's access, checked on every request.
- It has no end date. It stops when the person token is revoked or the person is removed
  from `people.yaml`. Someone who loses a device needs a new person token.
- The app's access token lasts an hour and is renewed in the background. If a renewal token
  is used a second time later on, which happens when it was stolen, the connection ends.

Codes are sent only to addresses Peregrine knows: Claude, ChatGPT, VS Code and programs on
the person's own computer. For another app, add the address it returns to, exactly:

```sh
OAUTH_REDIRECT_URIS=https://ai.example.com/oauth/callback
```

### Claude

- **Free, Pro, Max:** Settings → Connectors → Add custom connector, enter
  `https://peregrine.example.com/mcp` and connect. The Free plan allows one custom connector.
- **Team, Enterprise:** an owner adds it once in Organization settings → Connectors. Then each
  person finds it in their connectors, selects Connect and signs in with their own person
  token.

See [Claude's guide](https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors).

### ChatGPT

On the web, open [chatgpt.com/plugins](https://chatgpt.com/plugins), select the plus button
and add a custom MCP server with the address above and OAuth. In a workspace, an administrator
may have to allow it or add it for everyone. Which plans can add custom servers changes, so
check [OpenAI's guide](https://developers.openai.com/api/docs/guides/developer-mode).

### Codex

```sh
codex mcp add peregrine --url https://peregrine.example.com/mcp   # opens the sign-in
codex mcp login peregrine                                         # to sign in again later
```

Or with the person token from the environment, in `~/.codex/config.toml`:

```toml
[mcp_servers.peregrine]
url = "https://peregrine.example.com/mcp"
bearer_token_env_var = "PEREGRINE_MCP_TOKEN"
```

### GitHub Copilot

In VS Code, add the server to `.vscode/mcp.json` or your user configuration and start it;
VS Code opens the sign-in:

```json
{
  "servers": {
    "peregrine": { "type": "http", "url": "https://peregrine.example.com/mcp" }
  }
}
```

In Copilot CLI, pass the person token:

```sh
copilot mcp add --transport http peregrine https://peregrine.example.com/mcp \
  --header "Authorization: Bearer $PEREGRINE_MCP_TOKEN"
```

With Copilot Business or Enterprise, the organization must first turn on the "MCP servers in
Copilot" policy. Copilot's cloud agent on GitHub.com cannot use servers with a sign-in.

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

## Without an AI API key

Rules, incidents, notifications, Jira issues, vulnerabilities and reports work without the
`ai` section of `peregrine.yaml`. Without it there is no automatic analysis of incidents and
no chat in the panel; people ask their own AI app instead: "Analyse incident 42 and say what
to fix first." `get_incident` gives it the details, the timeline and the logs, and
`get_project` and `get_skill` the project's context. Its answer stays in that app: it is not
added to the incident or the Jira issue.
