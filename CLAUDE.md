# CustomCRM: rules for contributors (human and AI)

- TypeScript strict; no `any`, no non-null assertions, no disabled lint rules without a written reason.
- Every API route declares Zod schemas for params, query, body and responses. Shared shapes go in `packages/shared`.
- Errors are RFC 9457 problem responses. Never leak stack traces or SQL to clients.
- SQL only through Kysely; never build SQL from strings. Schema changes are new files in `apps/api/src/db/migrations/NNNN_name.sql`; never edit an applied migration.
- Tests first for domain logic. Database behaviour is tested against real Postgres, not mocks.
- Never skip or weaken a test to make CI pass.
- Run `pnpm check` before pushing. One test file: `pnpm --filter @customcrm/<api|web> exec vitest run <path>`. Run tools with `pnpm exec`.
- Record a spec decision (a scope change, a route or limit the ticket didn't ask for) on the ticket: a scope line and a comment saying why. A PR description only reports it.
- Back a claim about how a library or the database behaves with the command or test that showed it.
- Pin exact dependency versions; justify each new dependency in the PR.

## Agent skills

### Issue tracker

Issues live in GitHub Issues for `LKHardstyle/CustomCRM`, managed with the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root, plus feature rules in `docs/domain/`. See `docs/agents/domain.md`.
