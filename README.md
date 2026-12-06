# CustomCRM

An in-house CRM built for a team of 100+ people, with a strong focus on code quality, security and predictable behaviour.

## Stack

| Layer    | Choice                                                          |
| -------- | --------------------------------------------------------------- |
| Language | TypeScript (strict) everywhere                                  |
| Frontend | React, Vite, TanStack Query                                     |
| Backend  | Node.js, Fastify, Zod (shared schemas validate every request)   |
| Database | PostgreSQL, Kysely (type-safe SQL), plain-SQL migrations        |
| Auth     | Server-side sessions; Entra ID (OIDC) sign-in planned           |
| Quality  | pnpm workspaces, Vitest, ESLint (strict type-checked), Prettier |
| CI       | GitHub Actions, CodeQL, dependency audit, Renovate              |

Why: see [docs/adr/0001-tech-stack.md](docs/adr/0001-tech-stack.md).

## Layout

```
apps/api         Fastify HTTP API
apps/web         React single-page app
packages/shared  Zod schemas and types shared by API and web
docs/adr         Architecture decision records
```

## Getting started

Requirements: Node.js 26 (see `.nvmrc`), pnpm 10 (via `corepack enable`), Docker.

```sh
pnpm install
docker compose up -d                  # Postgres on 127.0.0.1:5432
cp apps/api/.env.example apps/api/.env
pnpm --filter @customcrm/api migrate
pnpm --filter @customcrm/api dev      # API on http://127.0.0.1:3000
pnpm --filter @customcrm/web dev      # Web on http://127.0.0.1:5173
```

Locally you sign in through the development sign-in (`DEV_SIGN_IN=true` in `apps/api/.env`) as any fake User with the Member or Admin Role. The API refuses to start in production with it switched on.

## Checks

```sh
export TEST_DATABASE_URL=postgres://customcrm:customcrm@127.0.0.1:5432/customcrm_test
pnpm check   # format, lint, typecheck, tests
```

Database tests run whenever `TEST_DATABASE_URL` is set, and CI always sets it.
