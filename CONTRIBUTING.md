# Contributing to Peregrine

Thanks for your interest. Bug reports, fixes, documentation and new integrations are
welcome.

## Before you start

- For a bug, open an issue with what you did, what you expected and what happened, and
  the Peregrine version or commit.
- For a feature or a larger change, open an issue first so we can agree on the approach
  before you write the code.
- Security problems go through private reporting, not issues: see [SECURITY.md](SECURITY.md).

## Development setup

Requirements: Node.js 22.12+ (see `.nvmrc`), pnpm 10, Docker.

```sh
pnpm install
cp .env.example .env
docker compose up -d postgres redis
pnpm dev
```

The repository layout and the documentation of each part are in the [README](README.md)
and in [docs/](docs).

AI coding agents (Claude Code and similar) do not use your `.env`. They follow
[AGENTS.md](AGENTS.md) and run with test keys from `.env.agents`.

## Making a change

1. Create a branch from `main` named `feature/<KEY>-<issue>-<short-description>` or
   `bugfix/<KEY>-<issue>-<short-description>`, for example
   `feature/PEREGRINE-42-discord-channel`.
2. Write tests with the change. Database code is tested on PGlite, so tests need no
   running Postgres; only the job tests need Redis on `localhost:6379`.
3. Commit in small steps with [Conventional Commits](https://www.conventionalcommits.org)
   messages in English: `feat(db): ...`, `fix(panel): ...`, `docs: ...`.
4. Run the same checks as CI before you push:

   ```sh
   pnpm format:check
   pnpm lint
   pnpm typecheck
   pnpm test
   pnpm build
   pnpm validate:example
   ```

5. Open a pull request that says what it changes and how you tested it, and links the
   issue (`Closes #42`).

## Guidelines

- TypeScript in strict mode; no `any` and no disabled lint rules without a comment that
  says why.
- The configuration repository is the source of truth: Peregrine reads projects, people,
  rules and skills from files and never edits them. The web panel stays read-only.
- Never commit credentials. Configuration refers to secrets as `${secret:NAME}`; CI scans
  the whole history for leaked credentials.
- Changes to the configuration format need the JSON Schema regenerated
  (`pnpm --filter @peregrine/schema run build`) and the example in `examples/config`
  kept valid. Changes to the database schema need a migration
  (`pnpm --filter @peregrine/db run db:generate --name <name>`).
- Document behaviour that users or operators see in `docs/` and, where it helps, in the
  README.

By contributing you agree that your contribution is licensed under the project's
[license](LICENSE).

Everyone taking part is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
