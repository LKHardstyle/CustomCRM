# Security

## Reporting

Report vulnerabilities privately to the repository owner. Do not open public issues for security problems.

## Baseline controls

- All input is validated with Zod schemas at the API boundary; unknown routes and invalid input return RFC 9457 problem responses without internal details.
- Security headers via Helmet (strict CSP, HSTS, no sniffing, no framing).
- Per-client rate limiting.
- Logs redact `Authorization`, `Cookie` and `Set-Cookie` headers.
- Configuration is validated at startup; errors name variables but never echo their values.
- Database: parameterised queries only (Kysely), statement timeouts, migrations under advisory lock.
- Supply chain: exact versions, frozen lockfile in CI, `pnpm audit`, CodeQL (default setup with the extended query suite, configured in the repository settings; it also scans the workflows), Renovate with release-age delay and pinned action digests.
- Secrets are never committed; `.env` files are git-ignored.
