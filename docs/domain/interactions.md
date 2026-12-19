# Interactions

An **Interaction** is a call, meeting, email or other contact the team had with one or more **Contact persons** of a **Company**, including an attempt that reached nobody. It is logged once and counts for every **User** who took part. See [contacts.md](contacts.md) for Companies and Contact persons, and [follow-ups.md](follow-ups.md) for the **Follow-ups** planned after an Interaction.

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
- A Contact person archived or moved to another Company later, or a User Deactivated later, stays named on their Interactions, marked as such (`archived`, `movedAway`, `deactivated`). **Plan follow-up** leaves such people out of what it copies, and starts with the planner when none of the Users is left.
- Every User reads every active Interaction. Archived ones, and their History, are for Admins and the Owners of their Company (see [Archiving and restoring](#archiving-and-restoring)).
- Logging an Interaction is not a change to its Company or Contact persons, so it doesn't appear in their History. It is the first entry of the Interaction's own History (see [History](#history)).

## Editing

- A User who took part may edit an Interaction (`PATCH /api/interactions/:id`): everything but its Company, which never changes. Any other User gets `403` (`not-a-participant`), whoever logged it.
- An edit sends the `version` it was loaded at, and gets `409` if someone changed the Interaction since. Fields left out stay as they are.
- An edit is checked as logging is (`400`, naming each problem at its place), with one exception: people already named on the Interaction may stay on it, though they have since been archived, moved to another Company or Deactivated. That way, correcting the kind of an old Interaction doesn't force anyone off it. Anyone newly added must be active, and a Contact person must work for its Company.
- A User who takes themselves off an Interaction can't edit it any more.
- The Interaction, its Company and the people it checks are locked until the edit is made, as when logging.
- An edit that changes nothing writes nothing: no new version and no History entry.

## History

Each Interaction has its own **History**, newest first, which every User reads while the Interaction is active, and only Admins and the Owners of its Company while it is archived (`GET /api/interactions/:id/history`, `limit` up to 100, `offset`). It starts when Interactions got a History: an Interaction logged before then has no entry for its logging.

- Logging it is a `created` entry by the User who logged it, listing everything it was logged with.
- Each edit that changes something is an `edited` entry by the User who made it, with each changed field's old and new value: `kind`, `direction`, `outcome`, `happenedAt` (an exact moment), `summary`, and `markedAnswered` (`true` or `false`, see [Unanswered](#unanswered)).
- The Contact persons and Users who were added or removed are listed one by one, by name as it was then: a removed one as the old value (`contactPersons` or `users`), an added one as the new.
- Archiving and restoring it are `archived` and `restored` entries by the Admin or Owner who did it, with their Note. One made along with its Company points to the Company's entry (`alongWithCompany`) and shows the Company's Note.
- As for every History, nobody can change or remove an entry once it is written (ADR 0005). An entry belongs to exactly one Company, Contact person or Interaction.

The web app shows it under each Interaction, like the History tab of a Company.

## A User's Interactions

- Every User can list the Interactions any User took part in (`GET /api/users/:id/interactions`), a Deactivated User's included, at any active Company, newest first, in pages. An Interaction is in the list of each User who took part and no one else's: logging one for others doesn't put it in your own.
- The web app's **My Interactions** page shows the signed-in User's by default, with a choice of any User, Deactivated Users marked as such. It lists them from `GET /api/users?includeDeactivated=true`.

## Unanswered

An Interaction is **Unanswered** from the moment it happens until it is answered. It is worked out from the Interactions on every read, never entered, so it always follows the current facts: editing an Interaction (its moment, direction, outcome or Contact persons) can make others Unanswered again, or answered.

- Only an outgoing Email, or an outgoing Call that reached nobody, can be Unanswered. Meetings, Other contact, reached outgoing Calls and every incoming Interaction are never Unanswered.
- It is Unanswered from the moment it happened, with no time threshold, until either:
  - a **later** (by its moment) incoming, reached Interaction of any kind involves any of the Contact persons it was aimed at, at whichever Company it was logged. One from another Contact person of the same Company doesn't answer it, nor does an outgoing one, one that reached nobody, or one from before it; or
  - a User who took part **marks it answered** by hand, for a reply that wasn't logged.
- Every Interaction in a response says whether it is Unanswered (`unanswered`) and whether it was marked answered by hand (`markedAnswered`).
- Marking it answered, and undoing that, is an edit (`PATCH /api/interactions/:id` with `markedAnswered` and `version`): only by a User who took part (`403` otherwise), `409` if stale, and recorded in its History as a change of `markedAnswered`. Only an outgoing Email, or an outgoing Call that reached nobody, as the edit leaves it, can be marked answered (`400` at `/markedAnswered`). One already answered by a reply can be marked too, so it stays answered if that reply is later edited away. Undoing is always allowed.
- `GET /api/interactions/unanswered` lists the Unanswered Interactions at every active Company, oldest first, so the longest waiting comes first, in pages (`limit` up to 100, `offset`). With `userId`, only those that User took part in (`404` if there is no such User).
- An archived Interaction is never Unanswered, and never answers one: archiving a reply makes what it answered Unanswered again, and restoring it answers it again.
- The web app marks each Unanswered Interaction with an **Unanswered** badge, and offers **Mark answered** to the Users who took part, and **Undo** on one they marked. Its **Unanswered** page lists the signed-in User's by default, with a choice of any User, like My Interactions.

## Archiving and restoring

Nothing is deleted. An Interaction logged by mistake (for example against the wrong Company) is **archived**: it disappears from use, and its data stays.

- An **Admin**, or an **Owner** of its Company (ADR 0006), archives an Interaction on its own (`POST /api/interactions/:id/archive`) or restores it (`POST /api/interactions/:id/restore`), whoever took part in it. Any other Member gets `403` (`role-required`), and the web app doesn't show them **Archive**. The check is made against the Company's current Owners in the same transaction as the change (see [contacts.md](contacts.md#what-owners-may-do)).
- Both send the `version` the client loaded (`409` if stale) and take an optional **Note**, with the same rules as for Companies: plain text, trimmed, at most 500 characters (`400` if longer), blank means none. The Note is kept on the History entry, for every User who can read that History.
- Archiving a **Company** archives its active Interactions in the same transaction. Each records that it was archived along with its Company, and gets a History entry that points to the Company's entry and shows its Note. Restoring the Company restores those, with an entry each, but not Interactions archived on their own.
- An archived Interaction can be restored only while its Company is active. While the Company is archived, restoring the Interaction on its own is refused with `409` (`company-archived`), whatever `version` was sent, as reloading would not help: restore the Company first.
- A **Contact person** archived on their own leaves their Interactions in place; they stay named on them, marked as archived.
- Archived Interactions disappear from every list (a Company's, a Contact person's, a User's and the Unanswered list) and from working out Unanswered. An archived one can't be edited (`404`). It and its History are for Admins and the Owners of its Company: any other Member gets `404`, as for any archived record.
- The **Archived view** lists archived Interactions too (`GET /api/archived/interactions`), most recently archived first, in pages (`limit` up to 100, `offset`), with whether each was archived along with its Company and whether that Company is archived. An Admin sees all of them, a Member those of the Companies they own (none if they own none). Each one's History is read there, and it is restored there. There is no search here (the header search finds Interactions by their summary; see `search.md`), so the web app loads more on request (**Show more**) until every one is listed.
- Companies archived before Interactions could be archived kept their Interactions active, only hidden. Migration 0010 marked those as archived along with their Company, at the Company's archival time, so restoring the Company restores them too. Like migration 0004 for Contact persons, it invented no History entries for them.

## Heading

Each Interaction gets a heading built by the web app from its facts, never stored: kind, who (the Users, then the Contact persons with their Company, the arrow pointing the way the contact went), when, and "not reached" if nobody was reached. For example:

> Call · Anna Schulz, Ben Bauer → Maria Schmidt (Globex) · 9 Dec 2026, 14:00 · not reached

Links in a summary are clickable.

## Lists

A Company's page and a Contact person's page list their Interactions, newest first by the moment each happened, in pages (`limit` up to 100, `offset`).

## API

Every route needs a signed-in User. The Role column is the lowest Role allowed; each route declares it next to its definition in `apps/api/src/interactions/routes.ts`. Archiving, restoring and the Archived view are open to Members, but a Member may archive and restore only the Interactions of companies they own, and the Archived list shows them only those.

| Method | Path                                    | Role   | Purpose                                                                                          |
| ------ | --------------------------------------- | ------ | ------------------------------------------------------------------------------------------------ |
| POST   | `/api/companies/:id/interactions`       | Member | Log an Interaction on a company                                                                  |
| GET    | `/api/companies/:id/interactions`       | Member | A company's Interactions, newest first (`limit`, `offset`)                                       |
| GET    | `/api/contact-persons/:id/interactions` | Member | A Contact person's Interactions, at any company, newest first (`limit`, `offset`)                |
| GET    | `/api/interactions/unanswered`          | Member | The Unanswered Interactions, oldest first (`userId`, `limit`, `offset`)                          |
| GET    | `/api/interactions/:id`                 | Member | One Interaction                                                                                  |
| PATCH  | `/api/interactions/:id`                 | Member | Edit an Interaction, everything but its Company, or mark it answered (only a User who took part) |
| GET    | `/api/interactions/:id/history`         | Member | An Interaction's History, newest first (`limit`, `offset`)                                       |
| GET    | `/api/users`                            | Member | The active Users, by name, to pick those who took part (`includeDeactivated`)                    |
| GET    | `/api/users/:id/interactions`           | Member | The Interactions a User took part in, newest first (`limit`, `offset`)                           |
| POST   | `/api/interactions/:id/archive`         | Member | Archive an Interaction on its own (`version`, optional `note`)                                   |
| POST   | `/api/interactions/:id/restore`         | Member | Restore an archived Interaction while its company is active (`version`, optional `note`)         |
| GET    | `/api/archived/interactions`            | Member | Archived Interactions, most recently archived first (`limit`, `offset`)                          |

Errors are RFC 9457 problem responses; validation errors list the offending fields. Editing an Interaction someone else took part in answers `403` with the `not-a-participant` problem. Restoring an Interaction whose Company is archived answers `409` with the `company-archived` problem. Archiving or restoring one at a Company a Member doesn't own answers `403` with the `role-required` problem.
