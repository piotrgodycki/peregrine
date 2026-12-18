# Peregrine

Self-hosted monitoring for agencies and teams that run many web projects at once.
Peregrine keeps an up-to-date inventory of what runs where, matches it against
vulnerability feeds, turns logs and metrics into deduplicated incidents, and routes
each incident to the person who owns the project.

> **Status:** early development. The pieces below are being built step by step;
> today there is the service skeleton, the configuration format with its validator,
> and the database with configuration sync.

## How it works

- **Agents** on your servers send versions, process state, log excerpts and resource
  usage to the central service.
- **The central service** (this repository) stores readings, keeps the inventory,
  evaluates rules, opens incidents and sends notifications.
- **Configuration is code.** Projects, people and their roles, channels, rules,
  AI skills and MCP servers live in a separate, private configuration repository.
  Changes go through pull requests and are deployed on merge.

## Repository layout

| Path              | Contents                                                   |
| ----------------- | ---------------------------------------------------------- |
| `apps/api`        | Central service (NestJS on Fastify, TypeScript)            |
| `packages/schema` | Shared contracts: configuration format and agent payload   |
| `packages/cli`    | `peregrine` command-line tool for validating configuration |

## Quick start

Requirements: Node.js 22.12+, pnpm 10, Docker.

```sh
pnpm install
cp .env.example .env
docker compose up -d postgres redis
pnpm dev
curl http://localhost:3000/health
```

Or run the whole stack in containers:

```sh
docker compose up --build
```

## Configuration

Projects, people, roles, channels, rules, AI skills and MCP servers are defined as files
in a configuration repository. See [docs/configuration.md](docs/configuration.md) and the
example in [`examples/config`](examples/config).

```sh
pnpm build
node packages/cli/dist/main.js config validate examples/config
```

## Development

```sh
pnpm lint        # ESLint with type-aware rules
pnpm typecheck   # TypeScript in strict mode
pnpm test        # Vitest
pnpm build       # compile all packages
pnpm format      # Prettier
```

## License

To be decided before the first public release.
