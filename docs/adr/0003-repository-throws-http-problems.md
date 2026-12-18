# ADR 0003: Feature repositories throw HTTP problems

Status: accepted (2026-12-07); widened to the Interactions repository (2026-12-09), the Follow-ups repository (2026-12-16), and the Deals, Contracts and Catalogue repositories (2026-12-17)

The feature repositories (contacts in `apps/api/src/contacts/repository.ts`, Interactions in `apps/api/src/interactions/repository.ts`, Follow-ups in `apps/api/src/follow-ups/repository.ts`, Deals in `apps/api/src/deals/repository.ts`, Contracts in `apps/api/src/contracts/repository.ts`, and the Catalogue in `apps/api/src/catalogue/repository.ts` and `apps/api/src/catalogue/supplies.ts`) throw typed HTTP problems directly (`notFound`, `staleVersion`, `duplicate` and `invalidRequest` from `http/errors.ts`), instead of domain errors that the HTTP layer maps to problems. Each repository's only caller is its HTTP routes. A domain-error seam would have just one adapter: it would add a mapping table and move the complexity rather than concentrate it.

## Considered Options

- **Domain errors mapped at the HTTP edge** were rejected for now. Reopen this when a repository gets a second caller that isn't HTTP, such as an import job or a scheduled task. Two adapters would then make the seam real.

## The expiry sweep, a caller that isn't HTTP (2026-12-17)

The expiry sweep (`apps/api/src/contracts/sweep.ts`, #90) is the first scheduled caller, the trigger named above. It calls no repository: it calls only `recomputeRelationships` (`apps/api/src/contacts/relationships.ts`), which throws no problems, and the scheduler logs whatever a run throws. So the repositories still have one adapter each, and the decision stands. Reopen it when the sweep, an import job or another non-HTTP caller needs a repository function that throws problems.
