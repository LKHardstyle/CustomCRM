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
- Every Contact person must be active and work for that Company, and every User must be active, not **Deactivated**. Otherwise the API answers `400`, naming each offending one at its place in `contactPersonIds` or `userIds` (for example `/contactPersonIds/1`: "Peter Gibbons doesn't work for Globex."). Naming someone twice names them once.
- "Not in the future" is checked against the server's clock (`400` at `/happenedAt`). The moment is stored exactly and shown in each viewer's local time zone.
- The User logging an Interaction need not be among those who took part. The web app ticks them by default.
- The Company, its Contact persons and the Users are locked while an Interaction is logged, so none of them can be archived, moved or Deactivated at the same moment.
- An Interaction stays with its Company when a Contact person moves to another Company, and still shows on that person's page. From then on they can only take part in their new Company's Interactions.
- A Contact person archived later, or a User Deactivated later, stays named on their Interactions, marked as such (`archived`, `deactivated`).
- Every User reads every Interaction of an active Company. Until Interactions can be archived themselves (#53), an archived Company's Interactions are not listed anywhere, for Admins either; #53 makes them Admin-only.
- Logging an Interaction is not a change to its Company or Contact persons, so it doesn't appear in their History. It is the first entry of the Interaction's own History (see [History](#history)).

## Editing

- A User who took part may edit an Interaction (`PATCH /api/interactions/:id`): everything but its Company, which never changes. Any other User gets `403` (`not-a-participant`), whoever logged it.
- An edit sends the `version` it was loaded at, and gets `409` if someone changed the Interaction since. Fields left out stay as they are.
- An edit is checked as logging is (`400`, naming each problem at its place), with one exception: people already named on the Interaction may stay on it, though they have since been archived, moved to another Company or Deactivated. That way, correcting the kind of an old Interaction doesn't force anyone off it. Anyone newly added must be active, and a Contact person must work for its Company.
- A User who takes themselves off an Interaction can't edit it any more.
- The Interaction, its Company and the people it checks are locked until the edit is made, as when logging.
- An edit that changes nothing writes nothing: no new version and no History entry.

## History

Each Interaction has its own **History**, newest first, which every User reads (`GET /api/interactions/:id/history`, `limit` up to 100, `offset`). It starts when Interactions got a History: an Interaction logged before then has no entry for its logging.

- Logging it is a `created` entry by the User who logged it, listing everything it was logged with.
- Each edit that changes something is an `edited` entry by the User who made it, with each changed field's old and new value: `kind`, `direction`, `outcome`, `happenedAt` (an exact moment) and `summary`.
- The Contact persons and Users who were added or removed are listed one by one, by name as it was then: a removed one as the old value (`contactPersons` or `users`), an added one as the new.
- As for every History, nobody can change or remove an entry once it is written (ADR 0005). An entry belongs to exactly one Company, Contact person or Interaction.

The web app shows it under each Interaction, like the History tab of a Company.

## A User's Interactions

- Every User can list the Interactions any User took part in (`GET /api/users/:id/interactions`), a Deactivated User's included, at any active Company, newest first, in pages. An Interaction is in the list of each User who took part and no one else's: logging one for others doesn't put it in your own.
- The web app's **My Interactions** page shows the signed-in User's by default, with a choice of any User, Deactivated Users marked as such. It lists them from `GET /api/users?includeDeactivated=true`.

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
| GET    | `/api/interactions/:id`                 | Member | One Interaction                                                                   |
| PATCH  | `/api/interactions/:id`                 | Member | Edit an Interaction, everything but its Company (only a User who took part)       |
| GET    | `/api/interactions/:id/history`         | Member | An Interaction's History, newest first (`limit`, `offset`)                        |
| GET    | `/api/users`                            | Member | The active Users, by name, to pick those who took part (`includeDeactivated`)     |
| GET    | `/api/users/:id/interactions`           | Member | The Interactions a User took part in, newest first (`limit`, `offset`)            |

Errors are RFC 9457 problem responses; validation errors list the offending fields. Editing an Interaction someone else took part in answers `403` with the `not-a-participant` problem.

## Not yet

Unanswered, and archiving and restoring Interactions come in later sub-issues of #48.
