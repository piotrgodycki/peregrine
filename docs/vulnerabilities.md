# Vulnerabilities

The central service checks every component in the inventory against
[OSV](https://osv.dev), which aggregates the GitHub Advisory Database, the npm, Maven
and Packagist advisories and the CVE records that reference them. A component affected
by an advisory gets an open **finding**; when the component is upgraded, removed, or the
advisory stops listing its version, the finding is resolved.

## What is checked

| Inventory ecosystem | OSV ecosystem | Example                               |
| ------------------- | ------------- | ------------------------------------- |
| `npm`               | `npm`         | `next@14.1.0`, `lodash@4.17.20`       |
| `maven`             | `Maven`       | `org.apache.commons:commons-text@1.9` |
| `composer`          | `Packagist`   | `phpmailer/phpmailer@6.5.0`           |

WordPress core, plugins and themes and AEM itself are not in OSV. They stay in the
inventory and are queried there (`peregrine inventory find`); dedicated feeds for them
come later. Operating system packages and runtimes are not checked yet.

OSV decides whether a version is affected, using each advisory's own version ranges, so
no version comparison of ours is involved.

## When scans run

The API runs scans as BullMQ jobs on `REDIS_URL`:

- every `VULN_SCAN_INTERVAL` (default `6h`), for the whole inventory, so new advisories
  are found for components that did not change;
- `VULN_SCAN_DELAY` (default `30s`) after a reading changed an inventory. Readings that
  arrive while a scan waits share it; one that arrives while a scan runs gets one
  follow-up scan.

Redis holds one schedule for all API instances and each scan runs on one of them.
`JOBS_ENABLED=false` turns the jobs off, for example on an instance that only receives
readings. `JOBS_PREFIX` (default `peregrine`) separates installations sharing one Redis.

OSV's answer for a package version is reused for `VULN_CACHE_TTL` (default `12h`), so
a server reporting every minute does not cause a request for each of its packages. Each
version is asked about once however many servers run it, in batches of 500. An advisory
is fetched again only when OSV reports a newer `modified` time.

If OSV cannot be reached the scan fails, is logged, and changes nothing; the next one
tries again. An advisory that could not be fetched is tried again on the next scan, and
the components it concerns keep their findings until then.

## Severity

| Severity   | Taken from                                                         |
| ---------- | ------------------------------------------------------------------ |
| `critical` | GitHub's rating `CRITICAL`, or a CVSS v3 base score of 9.0 or more |
| `high`     | `HIGH`, or 7.0–8.9                                                 |
| `medium`   | `MODERATE`, or 4.0–6.9                                             |
| `low`      | `LOW`, or 0.1–3.9                                                  |
| `unknown`  | No rating and no CVSS v3 vector                                    |

GitHub's rating wins when both exist, because it is what the advisory's authors chose.
The CVSS score is computed from the vector and shown next to the severity. `unknown`
counts as `medium` when filtering, so it is not hidden by `--severity medium`.

## Events

| Event                    | Details                                                                       |
| ------------------------ | ----------------------------------------------------------------------------- |
| `vulnerability.found`    | Advisory id, CVE aliases, summary, severity, package, version, fixed versions |
| `vulnerability.resolved` | Advisory id, package, version, `resolution` and the new version when upgraded |

`resolution` is `upgraded`, `removed` or `no-longer-affected` (the advisory was
withdrawn or corrected). Rules (a later step) turn these events into incidents.

## Commands

```sh
peregrine vulnerabilities list [project] [--severity high]   # open findings, most severe first
peregrine vulnerabilities scan [--osv-url URL] [--cache-ttl 12h]
peregrine events --type vulnerability.found vulnerability.resolved --since 7d
```

`vulnerabilities scan` runs the same scan as the job, directly against the database and
without Redis; by default it asks OSV about every package version again. Both commands
take `--database-url` (default `$DATABASE_URL`) and `--json`.

Example output:

```text
SEVERITY  SERVER               PACKAGE          FIXED IN  ADVISORY                                 SUMMARY
high 7.5  shop-frontend/web-1  next@14.1.0      14.1.1    GHSA-fr5h-rqp8-mj6g (CVE-2024-34351)     Next.js Server-Side Request Forgery in Server Actions
high 7.2  shop-frontend/web-1  lodash@4.17.20   4.17.21   GHSA-35jh-r3h4-6jhm (CVE-2021-23337)     Command Injection in lodash

2 open findings on 1 server.
```

## Configuration

| Variable             | Default                | Meaning                                       |
| -------------------- | ---------------------- | --------------------------------------------- |
| `JOBS_ENABLED`       | `true`                 | Run background jobs on this instance          |
| `JOBS_PREFIX`        | `peregrine`            | Prefix of the BullMQ keys in Redis            |
| `VULN_SCAN_INTERVAL` | `6h`                   | How often the whole inventory is checked      |
| `VULN_SCAN_DELAY`    | `30s`                  | Wait after a changed inventory before a scan  |
| `VULN_CACHE_TTL`     | `12h`                  | How long OSV's answer for a version is reused |
| `OSV_API_URL`        | `https://api.osv.dev/` | OSV API, e.g. a mirror                        |

The API needs outbound HTTPS to `api.osv.dev`.
