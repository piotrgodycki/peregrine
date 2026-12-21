# Agent readings

Agents send the central service a **reading** about once a minute: a snapshot of one
server with its host metrics, runtimes, component versions, processes, HTTP checks,
grouped log errors and platform details (AEM, WordPress, Node.js). Readings are stored
as received (characters PostgreSQL cannot store, such as NUL, become `U+FFFD`), and each one updates the server's inventory and events
([inventory.md](inventory.md)).

## Agent tokens

Each server in the configuration gets its own token. The token decides which server a
reading belongs to; nothing in the payload can name another server.

```sh
peregrine agent token create shop-frontend web-1     # prints the token once
peregrine agent token list [project] [--all]         # prefixes, status, last use
peregrine agent token rotate shop-frontend web-1 --grace 24h
peregrine agent token revoke pgr_X4I4INO2            # by prefix or id
```

All commands take `--database-url` (default `$DATABASE_URL`) and `--json`.

- Tokens look like `pgr_` followed by 43 random characters (256 bits). Only their
  SHA-256 hash is stored, with the first 12 characters to tell them apart in listings.
  A lost token cannot be recovered; issue a new one.
- A token can be issued only for a server present in the deployed configuration.
- **Rotation** issues a new token and keeps the server's current tokens working for the
  grace period (default 24 hours), so the agent can be switched without a gap.
  `--grace 0` revokes them at once.
- Removing a server or project from the configuration stops its tokens from working.
  Restoring it makes them work again unless they were revoked.

## `POST /v1/ingest`

```http
POST /v1/ingest
Authorization: Bearer pgr_…
Content-Type: application/json

{ "version": 1, "readingId": "…", "collectedAt": "2026-12-18T10:00:00Z", … }
```

| Status | `error`               | Meaning                                                                   |
| ------ | --------------------- | ------------------------------------------------------------------------- |
| 202    |                       | Stored. Body: `status: "accepted"`, `readingId`, `receivedAt`, `warnings` |
| 200    |                       | Already stored earlier with the same `readingId` (`status: "duplicate"`)  |
| 400    |                       | The body is not valid JSON                                                |
| 401    | `missing_token`       | No `Authorization: Bearer` header                                         |
| 401    | `invalid_token`       | Unknown, revoked or rotated token, or the server was removed              |
| 413    |                       | Body larger than `INGEST_MAX_BODY_BYTES` (default 5 MB)                   |
| 422    | `unsupported_version` | `version` not accepted; `supportedVersions` lists the accepted ones       |
| 422    | `invalid_reading`     | `issues` lists each invalid field by path, e.g. `host.cpu.cores`          |
| 422    | `collected_in_future` | `collectedAt` is more than 5 minutes ahead of the central service         |
| 429    | `rate_limited`        | Too many readings from this token; wait `Retry-After` seconds             |

Agents should retry network errors, 5xx and 429 **with the same `readingId`**, so a
reading that was stored before the connection dropped is not stored twice. Other 4xx
responses need a fix and should not be retried.

A hostname in the reading that differs from the configured one does not reject it; the
response and the service log carry a warning, since it usually means a token was copied
to the wrong server.

Each token may send `INGEST_RATE_LIMIT_PER_MINUTE` readings per minute (default 10,
with bursts up to the same number). The limit is kept per API instance.

## Reading format

The format is defined with zod in
[`packages/schema/src/ingest/reading.ts`](../packages/schema/src/ingest/reading.ts) and
exported as JSON Schema in
[`packages/schema/json-schema/reading-v1.schema.json`](../packages/schema/json-schema/reading-v1.schema.json)
for agents written in other languages.

| Field         | Contents                                                                                                             |
| ------------- | -------------------------------------------------------------------------------------------------------------------- |
| `version`     | Format version, `1`                                                                                                  |
| `readingId`   | UUID chosen by the agent; makes resending harmless                                                                   |
| `collectedAt` | When the snapshot was taken, ISO 8601 with a time zone                                                               |
| `agent`       | Agent name and version                                                                                               |
| `host`        | Hostname, OS, uptime, CPU (cores, load), memory, disks                                                               |
| `runtimes`    | Node.js, Java, PHP, nginx, Apache httpd, MySQL, MariaDB with versions                                                |
| `components`  | Packages by ecosystem: npm, maven, composer, WordPress core/plugins/themes, AEM, OSGi bundles, OS packages           |
| `processes`   | Monitored processes with status, restarts, CPU and memory                                                            |
| `checks`      | HTTP checks run from the server: status code, duration, error, TLS days left                                         |
| `logs`        | Log lines grouped by fingerprint, with counts and first/last seen                                                    |
| `platform`    | `aem` (role, bundles, replication queues, Dispatcher), `wordpress` (updates, overdue WP-Cron), `node` (applications) |

Compatibility rules:

- Every reading carries `version`. The central service accepts each version listed in
  `SUPPORTED_INGEST_VERSIONS`, so it can be upgraded before the agents.
- Within a version, new fields are added only as optional, and unknown fields are
  ignored, so a newer agent also works with an older central service.

## Simulator

`peregrine-simulator` sends readings the way the agent will, including retries with the
same `readingId`. It knows three kinds of servers and four scenarios:

| `--profile` | Server (default hostname from `examples/config`)                       |
| ----------- | ---------------------------------------------------------------------- |
| `node`      | Next.js shop under pm2 behind nginx (`shop-web-1.example.com`)         |
| `aem`       | AEM 6.5 publish instance on Java 17 (`aem-publish-1.example.com`)      |
| `wordpress` | WordPress with WooCommerce on PHP-FPM and MariaDB (`blog.example.com`) |

| `--scenario` | What the server is going through                                                                                           |
| ------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `healthy`    | Normal load, everything running                                                                                            |
| `degraded`   | High load, slow checks, bursts of errors, blocked AEM replication queue, overdue WP-Cron                                   |
| `outage`     | Application process down, checks failing, a fatal log line                                                                 |
| `vulnerable` | Healthy, but with versions that have published advisories (e.g. `next@14.1.0`, `commons-text 1.9`, `contact-form-7 5.3.1`) |

```sh
peregrine-simulator --profile aem --scenario degraded --token pgr_… --count 0
peregrine-simulator --profile wordpress --dry-run --seed 1   # print JSON, send nothing
```

Options: `--url` (default `$PEREGRINE_URL` or `http://localhost:3000`), `--token`
(default `$PEREGRINE_TOKEN`), `--hostname`, `--interval` (default `60s`), `--count`
(default 1, `0` runs until stopped) and `--seed` for reproducible readings.
