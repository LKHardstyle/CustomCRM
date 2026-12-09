# Interactions

An **Interaction** is a call, meeting, email or other contact the team had with one or more **Contact persons** of a **Company**, including an attempt that reached nobody. It is logged once and counts for every **User** who took part. See [contacts.md](contacts.md) for Companies and Contact persons.

## Rules

- An Interaction has:
  - exactly one **Company**, the one it took place with;
  - one or more of that Company's **Contact persons**;
  - one or more **Users** who took part;
  - a **kind**: Call, Meeting, Email or Other. The list is fixed; changing it is a code change;
  - a **direction**: outgoing (the team contacted them) or incoming (they contacted the team);
  - an **outcome**: reached or not reached (a call nobody answered, a meeting nobody came to);
  - the exact **moment** it happened, never in the future;
  - an optional **summary**: plain text, trimmed, at most 5,000 characters. A blank summary is none.
- Any User may log one (`POST /api/companies/:id/interactions`), on an active Company only (`404` otherwise).
- Every Contact person must be active and work for that Company, and every User must be active, not **Deactivated**. Otherwise the API answers `400`, naming each offending one at its place in `contactPersonIds` or `userIds` (for example `/contactPersonIds/1`: "Peter Gibbons doesn't work for Globex."). Naming someone twice names them once. One Interaction names at most 50 Contact persons and 50 Users.
- "Not in the future" is checked against the server's clock (`400` at `/happenedAt`). The moment is stored exactly and shown in each viewer's local time zone.
- The User logging an Interaction need not be among those who took part. The web app ticks them by default.
- The Company, its Contact persons and the Users are locked while an Interaction is logged, so none of them can be archived, moved or Deactivated at the same moment.
- An Interaction stays with its Company when a Contact person moves to another Company, and still shows on that person's page. From then on they can only take part in their new Company's Interactions.
- A Contact person archived later, or a User Deactivated later, stays named on their Interactions, marked as such (`archived`, `deactivated`).
- Every User reads every Interaction of an active Company. An archived Company's Interactions are not listed, on the Company or on any Contact person's page.
- Logging an Interaction is not a change to its Company or Contact persons, so it doesn't appear in their History.

## Heading

Each Interaction gets a heading built by the web app from its facts, never stored: kind, who (the Users, then the Contact persons with their Company, the arrow pointing the way the contact went), when, and "not reached" if nobody was reached. For example:

> Call · Anna Schulz, Ben Bauer → Maria Schmidt (Globex) · 9 Dec 2026, 14:00 · not reached

Links in a summary are clickable.

## Lists

A Company's page and a Contact person's page list their Interactions, newest first by the moment each happened, in pages (`limit` up to 100, `offset`).

## API

Every route needs a signed-in User. The Role column is the lowest Role allowed; each route declares it next to its definition in `apps/api/src/interactions/routes.ts`.

| Method | Path                                    | Role   | Purpose                                                                           |
| ------ | --------------------------------------- | ------ | --------------------------------------------------------------------------------- |
| POST   | `/api/companies/:id/interactions`       | Member | Log an Interaction on a company                                                   |
| GET    | `/api/companies/:id/interactions`       | Member | A company's Interactions, newest first (`limit`, `offset`)                        |
| GET    | `/api/contact-persons/:id/interactions` | Member | A Contact person's Interactions, at any company, newest first (`limit`, `offset`) |
| GET    | `/api/users`                            | Member | The active Users, by name, to pick those who took part                            |

Errors are RFC 9457 problem responses; validation errors list the offending fields.

## Not yet

Editing an Interaction and its History, a User's own list of Interactions, Unanswered, and archiving and restoring Interactions come in later sub-issues of #48.
