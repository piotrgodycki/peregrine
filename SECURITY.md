# Security policy

Peregrine stores agent tokens, person tokens and incident data, and reads secrets for
notification channels, Jira and AI providers. We take reports about it seriously.

## Reporting a vulnerability

Please do not open a public issue. Report it privately through GitHub:
**Security → Report a vulnerability** on this repository
([direct link](https://github.com/piotrgodycki/peregrine/security/advisories/new)).

Include what is affected (component, version or commit), how to reproduce it and what an
attacker could do. We will acknowledge the report within 5 working days, keep you posted
on the fix, and credit you in the advisory unless you prefer otherwise.

## Supported versions

Peregrine is in early development. Fixes go to `main` and to the latest release only.

## Scope

In scope: the central service (`apps/api`), the web panel (`apps/panel`), the CLI, the
published container images and the way they handle tokens, secrets and data sent to AI
providers.

Out of scope: vulnerabilities in third-party services Peregrine talks to (report those to
their vendors) and problems that need an attacker who already controls the server or the
configuration repository.

## Hardening notes for operators

- Run the panel and the API behind HTTPS; the panel's session cookies are `Secure` by
  default.
- Give the panel a database role that can only read (see [docs/panel.md](docs/panel.md)).
- Keep secret values out of the configuration repository; reference them as
  `${secret:NAME}` and set them in the server environment.
- Revoke agent and person tokens you no longer need (`peregrine agent token revoke`,
  `peregrine person token revoke`).
