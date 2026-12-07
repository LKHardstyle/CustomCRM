# ADR 0003: The contacts repository throws HTTP problems

Status: accepted (2026-12-07)

The contacts repository throws typed HTTP problems directly (`notFound`, `staleVersion` and `duplicate` from `http/errors.ts`), instead of domain errors that the HTTP layer maps to problems. The HTTP routes are the repository's only caller. A domain-error seam would have just one adapter: it would add a mapping table and move the complexity rather than concentrate it.

## Considered Options

- **Domain errors mapped at the HTTP edge** were rejected for now. Reopen this when the repository gets a second caller that isn't HTTP, such as an import job or a scheduled task. Two adapters would then make the seam real.
