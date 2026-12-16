# ADR 0003: Feature repositories throw HTTP problems

Status: accepted (2026-12-07); widened to the Interactions repository (2026-12-09) and the Follow-ups repository (2026-12-16)

The feature repositories (contacts in `apps/api/src/contacts/repository.ts`, Interactions in `apps/api/src/interactions/repository.ts`, Follow-ups in `apps/api/src/follow-ups/repository.ts`) throw typed HTTP problems directly (`notFound`, `staleVersion`, `duplicate` and `invalidRequest` from `http/errors.ts`), instead of domain errors that the HTTP layer maps to problems. Each repository's only caller is its HTTP routes. A domain-error seam would have just one adapter: it would add a mapping table and move the complexity rather than concentrate it.

## Considered Options

- **Domain errors mapped at the HTTP edge** were rejected for now. Reopen this when a repository gets a second caller that isn't HTTP, such as an import job or a scheduled task. Two adapters would then make the seam real.
