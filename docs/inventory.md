# Inventory and events

Every accepted reading updates the inventory of its server and is compared with the
previous reading. Differences are stored as **events**. Rules (a later step) turn events
into incidents; the inventory answers questions such as "where does Next.js below 15.2
run" on its own.

## Inventory

The inventory holds the components and runtimes of each server's newest reading. Each
item has a [Package URL](https://github.com/package-url/purl-spec), so one query or one
advisory feed works across ecosystems:

| Reading ecosystem  | PURL                                                                                                                                                                                          |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm`              | `pkg:npm/next@15.1.0`, `pkg:npm/%40sentry/nextjs@10.17.0`                                                                                                                                     |
| `maven`            | `pkg:maven/org.apache.commons/commons-text@1.9`                                                                                                                                               |
| `composer`         | `pkg:composer/phpmailer/phpmailer@6.10.0`                                                                                                                                                     |
| `os`               | `pkg:deb/ubuntu/openssl@3.0.13-0ubuntu3.6?distro=ubuntu-24.04`; `rpm` for Red Hat, Rocky, Alma, CentOS, Fedora and Amazon Linux; `apk` for Alpine; `generic` when the distribution is unknown |
| `wordpress-core`   | `pkg:wordpress/wordpress@6.8.3`                                                                                                                                                               |
| `wordpress-plugin` | `pkg:wordpress/plugin/contact-form-7@6.1.2`                                                                                                                                                   |
| `wordpress-theme`  | `pkg:wordpress/theme/astra@4.11.12`                                                                                                                                                           |
| `aem`              | `pkg:generic/adobe/aem-publish@6.5.22.0`                                                                                                                                                      |
| `osgi`             | `pkg:osgi/org.apache.sling.engine@2.15.6`                                                                                                                                                     |
| runtimes           | `pkg:generic/node@22.20.0`, listed with ecosystem `runtime`                                                                                                                                   |

`wordpress` and `osgi` are not registered PURL types; they are used because none exists.

The same package in two applications on one server (different `location`) is two items.
A reading collected before the newest one already applied (a late retry, for example) is
stored but does not change the inventory.

Versions are ordered the same way in every ecosystem: numeric segments as numbers
(`15.10` after `15.2`), pre-releases (`alpha`, `beta`, `canary`, `rc`, `SNAPSHOT`, `M1`…)
before the release, other suffixes (`-jre`, `ubuntu3`) after it, Debian epochs first.
This is precise enough for inventory queries; vulnerability matching uses each
advisory's own version ranges.

## Events

| Event                       | When                                                                              |
| --------------------------- | --------------------------------------------------------------------------------- |
| `agent.first_reading`       | The first reading of a server (one event, not one per component)                  |
| `component.added`           | A component or runtime appeared                                                   |
| `component.removed`         | A component or runtime disappeared                                                |
| `component.version_changed` | Its version changed; `direction` is `upgrade` or `downgrade`                      |
| `process.stopped`           | A process was running and is now `stopped`, `failed` or `restarting`              |
| `process.recovered`         | A process that was not running is running again                                   |
| `process.missing`           | A process is no longer in the reading                                             |
| `process.restarted`         | A running process has a higher restart count than before                          |
| `agent.silent`              | No reading arrived for the project's silence threshold                            |
| `agent.resumed`             | A reading arrived from a server marked silent                                     |
| `vulnerability.found`       | A component is affected by an advisory, see [vulnerabilities](vulnerabilities.md) |
| `vulnerability.resolved`    | A finding was resolved by an upgrade, a removal or a corrected advisory           |

Events found in a reading carry its `collectedAt` time and `readingId`.

### Silent agents

The API checks every `AGENT_SILENCE_CHECK_SECONDS` (default 60; 0 turns it off) for
servers that have sent nothing for longer than their project's threshold: the shortest
`missingFor` of the project's `heartbeat` rules, or 15 minutes when there is none.
Silence is measured from when readings arrived, not from the agent's clock. Each silence
is reported once, also with several API instances. Servers that never sent a reading are
shown as `never`, not as silent.

## Queries

```sh
peregrine inventory find next --below 15.2.0        # where an older Next.js runs
peregrine inventory find pkg:maven/org.apache.commons/commons-text --below 1.10.0
peregrine inventory list shop-frontend --server web-1 [--ecosystem npm]
peregrine inventory servers [project]               # reporting, silent or never
peregrine events [project] --since 24h [--type agent.silent component.version_changed]
```

All commands take `--database-url` (default `$DATABASE_URL`) and `--json`. They read the
database directly; the API gets read endpoints together with user authentication.
