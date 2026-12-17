# ADR 0007: Relationships follow from Deals and Contracts, never set by hand

Status: accepted (2026-12-17)

Until now a User sets a Company's **Relationships** by hand (#61). With **Deals** and **Contracts** (#63) we decided that all six follow from them by fixed rules and can't be set by hand at all. A Company is a Prospect while it has an open Deal and has never had a sales Contract. It is a Customer while a sales Contract is running, and a Former customer once none is. The same goes for Supplier and Former supplier with supplier Contracts. It is a Partner while a partnership Contract is running. The Team wants a Relationship to always mean something it can check: if a Company is a Customer, there is a Contract that makes it one.

## Considered Options

- **Set by hand, as before.** Simple, but nothing keeps a Relationship in step with what the Team actually sells and buys.
- **Rules plus a hand override.** It was rejected because the CRM would again show Relationships that no Contract backs, and a User would have to decide which one wins. A wrong Relationship is fixed at its cause, the Deal or Contract.
- **Rules for the sales Relationships only**, with Partner, Supplier and Former supplier left to hand. It was rejected for the same reason. Supplier and partnership Contracts exist, so every Relationship has something to follow.

## Consequences

- Every change to a Company's Relationships is a side effect of a Deal or Contract, or of time running out on a one-time Contract. The Company's History names the cause, and the CRM itself is the author when time alone caused the change.
- A Relationship can change with no request at all: a one-time Contract stops counting as running once the period Admins set has passed.
- `relationships` can no longer be sent on `POST` and `PATCH /api/companies`; it is read-only.
- Relationships set by hand before #63 stay until the Company's first Deal or Contract of that kind. Until then, a list shows the Companies whose Relationships no Contract backs.
- Winning or losing a Deal and editing a Contract change Relationships and can't simply be undone, so only a Company's Owners and Admins may do them (see ADR 0006).
