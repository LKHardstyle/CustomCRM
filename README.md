# CustomCRM

An in-house CRM built for a team of 100+ people, with a strong focus on code quality, security and predictable behaviour.

## Stack

| Layer    | Choice                                                          |
| -------- | --------------------------------------------------------------- |
| Language | TypeScript (strict) everywhere                                  |
| Frontend | React, Vite, TanStack Query                                     |
| Backend  | Node.js, Fastify, Zod (shared schemas validate every request)   |
| Database | PostgreSQL, Kysely (type-safe SQL), plain-SQL migrations        |
| Auth     | Server-side sessions; sign-in through Entra ID (OIDC, PKCE)     |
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
pnpm db:up                            # Postgres on 127.0.0.1:5432 (needs Docker running)
cp apps/api/.env.example apps/api/.env
pnpm --filter @customcrm/api migrate
pnpm --filter @customcrm/api dev      # API on http://127.0.0.1:3000
pnpm --filter @customcrm/web dev      # Web on http://127.0.0.1:5173
```

The agent skills for Claude Code and other coding agents aren't committed: `npx skills install` restores them from `skills-lock.json`, at the commits recorded there.

Locally you sign in through the development sign-in (`DEV_SIGN_IN=true` in `apps/api/.env`) as any fake User with the Member or Admin Role. The API refuses to start in production with it switched on.

## Sign-in through Entra ID

Users sign in with their company account through Microsoft Entra ID ([ADR 0002](docs/adr/0002-entra-id-sign-in.md)). Access and Roles come from two Entra groups:

- members of the **CRM group** may use the CRM, as **Members**;
- members of the **admin group** who are also in the CRM group are **Admins**. Someone only in the admin group gets no access.

IT sets up one app registration in Entra (a human-only step):

1. **Platform:** Web, with the redirect URI `https://<crm host>/api/auth/callback`. For local testing, also `http://localhost:5173/api/auth/callback`.
2. **Client secret:** create one. It goes into `ENTRA_CLIENT_SECRET`.
3. **Token configuration:** add the groups claim with _Security groups_, emitted as group IDs, in the ID token.
4. **API permissions (Microsoft Graph, delegated):** `openid`, `profile`, `email`, `offline_access`, `User.Read` and `GroupMember.Read.All`, then grant admin consent. Graph is asked only when a User is in too many groups to fit in the token (groups overage).

Then set these in the API's environment. In production all of them are required, and the API refuses to start without them. Elsewhere, set all or none:

| Setting                | Value                                                                                   |
| ---------------------- | --------------------------------------------------------------------------------------- |
| `ENTRA_DISCOVERY_URL`  | `https://login.microsoftonline.com/<tenant ID>/v2.0/.well-known/openid-configuration`   |
| `ENTRA_CLIENT_ID`      | The app registration's application (client) ID                                          |
| `ENTRA_CLIENT_SECRET`  | The client secret                                                                       |
| `ENTRA_REDIRECT_URL`   | The redirect URI above (HTTPS in production)                                            |
| `ENTRA_CRM_GROUP_ID`   | Object ID of the CRM group                                                              |
| `ENTRA_ADMIN_GROUP_ID` | Object ID of the admin group                                                            |
| `SESSION_SECRET`       | At least 32 random characters (`openssl rand -base64 48`); encrypts stored Entra tokens |

When Entra is configured, sign-in goes to Entra even if the development sign-in is on. The development sign-in page stays reachable at `/dev-sign-in`.

## Checks

```sh
export TEST_DATABASE_URL=postgres://customcrm:customcrm@127.0.0.1:5432/customcrm_test
pnpm check   # format, lint, typecheck, tests
```

Database tests run whenever `TEST_DATABASE_URL` is set, and CI always sets it. Without it they are skipped, with a warning.
