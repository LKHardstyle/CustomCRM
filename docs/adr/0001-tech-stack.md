# ADR 0001: Tech stack

Status: accepted (2026-12-06)

## Context

The CRM serves 100+ users and must be robust, secure and deterministic. The frontend is TypeScript.

## Decision

- **One language (TypeScript) end to end.** Request and response schemas are written once in Zod in `packages/shared` and enforced on both sides, so the client and server cannot drift apart.
- **Fastify** for the API: fast, small, a mature plugin ecosystem for security headers and rate limiting, schema-first routes.
- **PostgreSQL** for data: transactional, strong constraints, row-level locking, proven at far larger scale than ours.
- **Kysely** instead of an ORM: queries are explicit SQL with compile-time types, so there is no hidden query generation.
- **Plain SQL migrations** with checksums and an advisory lock: reviewable, applied exactly once, edits to applied migrations are rejected.
- **Node runs TypeScript directly** (type stripping, `erasableSyntaxOnly`): no build step for the API, so what we test is what we run.
- **Pinned everything**: exact dependency versions, lockfile, `engine-strict`, Node version in `.nvmrc`, Renovate for controlled updates with a 3-day release-age delay.
- **Auth via OIDC SSO** (planned): no passwords stored, users are managed in the company identity provider, server-side sessions in httpOnly cookies.

## Consequences

- Contributors need only TypeScript knowledge.
- Avoiding an ORM means writing SQL by hand; type safety comes from Kysely's table types.
