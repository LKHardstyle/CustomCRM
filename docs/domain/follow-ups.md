# Follow-ups

A **Follow-up** is the next contact the team plans with a **Company**: what to do, the day it is due, the **Users** it is for, and optionally some of the Company's **Contact persons**. It is either **Done** or not, and it is **overdue** once its day has passed and it is not Done. A Follow-up is what is planned; the [Interaction](interactions.md) is what then happened. See [contacts.md](contacts.md) for Companies and Contact persons, and `GLOSSARY.md` for the terms.

## Rules

- A Follow-up has:
  - exactly one **Company**, which never changes;
  - none, one or several of that Company's **Contact persons**;
  - one or more **Users** it is for;
  - a **description**: plain text, trimmed, at most 500 characters, required (`400` if blank). Links in it are clickable;
  - a **due date**: a calendar day (`YYYY-MM-DD`) with no time of day;
  - optionally, the **Interaction it came after**, active and at the same Company. The link is for context only and gives no rights;
  - who planned it and when, and whether it is **Done**, and if so who marked it and when. The server records these.
- Any User may plan one (`POST /api/companies/:id/follow-ups`) at an active Company (`404` otherwise), for any active Users.
  - From scratch, it is for the User planning it unless `userIds` says otherwise.
  - From an Interaction (**Plan follow-up**, sending `interactionId`), the web app fills in that Interaction's Contact persons and Users as they are at that moment, and the User may change them before saving. The API does the same when `userIds` or `contactPersonIds` is left out: it copies those of the Interaction who may still be named (active Users, active Contact persons who still work for the Company), and falls back to the User planning it if no User is left. It is a copy: people added to the Interaction later are not added to the Follow-up.
- Every Contact person must be active and work for the Company, and every User must be active, not **Deactivated**. Otherwise the API answers `400`, naming each offending one at its place (`/contactPersonIds/1`, `/userIds/0`), as for Interactions. A link to an Interaction that is archived, at another Company or doesn't exist is `400` at `/interactionId`. Naming someone twice names them once.
- The Company, its Contact persons, the Users and the Interaction are locked while a Follow-up is planned or edited, as when logging an Interaction.
- Planning a Follow-up is not a change to its Company, Contact persons or Interaction, so it doesn't appear in their History.
- A Follow-up has nothing to do with whether an Interaction is **Unanswered**: nothing creates one from an Unanswered Interaction, and it changes nothing about what is Unanswered.

## Due dates and time zones

- "Today", "due" and "overdue" follow **whoever is looking**: the viewer's browser time zone, with nothing stored. The same Follow-up may be overdue for a viewer in Berlin and still due today for one in Chicago.
- The web app sends its local date wherever the server needs "today", such as the navigation count (`today`).
- A new or changed due date must not be earlier than the server's UTC date minus one day, so that it is still today somewhere (`400` at `/dueDate`). The web app's date picker starts at the browser's today. A due date that has since passed may stay unchanged on an edit.

## Editing and marking Done

- The Users a Follow-up is for, the current **Owners** of its Company and **Admins** may edit it and mark it Done (`PATCH /api/follow-ups/:id`), see ADR 0006 as amended. Anyone else gets `403` (`cannot-change-follow-up`), including the User who planned it and the Users of the Interaction it came after. The Owners check is made in the same transaction as the change. A User who takes themselves off a Follow-up loses the right to edit it.
- An edit sends the `version` it was loaded at, and gets `409` if someone changed the Follow-up since. Fields left out stay as they are. An edit that changes nothing writes nothing: no new version and no History entry.
- Editable: `description`, `dueDate`, `userIds` (at least one), `contactPersonIds`, `interactionId` (set, change, or clear with `null`), and `done` (`true` marks it Done, `false` undoes that). Never editable: its Company, who planned it and when, and who marked it Done and when, which the server sets to whoever sends `done: true`.
- Editing is allowed whether or not it is Done. Done is only ever set by hand: logging an Interaction never marks a Follow-up Done. There is no Cancelled state: a Follow-up no longer needed is marked Done.
- An edit is checked as planning is, except that what is already on the Follow-up may stay: people since archived, moved to another Company or Deactivated, a due date that has passed, and a link to an Interaction since archived. Anyone newly added must be active, and a Contact person must work for its Company.

## People who leave

A Contact person who is archived or moves to another Company, and a User who is Deactivated, stay named on the Follow-up, marked as such (`archived`, `movedAway`, `deactivated`). The Follow-up stays in a Deactivated User's list. Nothing is removed or reassigned automatically: Owners and Admins hand the work over by editing it.

## History

Each Follow-up has its own **History**, newest first, which every User reads while it is active, and only Admins and the Owners of its Company while it is archived (`GET /api/follow-ups/:id/history`, `limit` up to 100, `offset`).

- Planning it is a `created` entry by the User who planned it, listing `description`, `dueDate`, `interactionId` (the Interaction's id) if it has one, and each Contact person and User.
- Each edit that changes something is an `edited` entry by the User who made it, with each changed field's old and new value: `description`, `dueDate`, `interactionId`, and `done` (`true` or `false`). Marking it Done or undoing that is such a change of `done`, by the User who did it.
- The Contact persons and Users who were added or removed are listed one by one, by name as it was then: a removed one as the old value (`contactPersons` or `users`), an added one as the new.
- Archiving and restoring it are `archived` and `restored` entries by the Admin or Owner who did it, with their Note. One made along with its Company points to the Company's entry (`alongWithCompany`) and shows the Company's Note.
- As for every History, nobody can change or remove an entry once it is written (ADR 0005).

## Archiving and restoring

Nothing is deleted. A Follow-up planned by mistake is **archived**: it disappears from use, and its data stays (ADR 0006, as for Interactions).

- An **Admin**, or an **Owner** of its Company, archives a Follow-up on its own (`POST /api/follow-ups/:id/archive`) or restores it (`POST /api/follow-ups/:id/restore`), with the `version` it was loaded at (`409` if stale) and an optional Note (at most 500 characters, `400` if longer; see [contacts.md](contacts.md#notes-on-archiving-and-restoring)). Any other Member gets `403` (`role-required`), including the User who planned it and the Users it is for, and the web app doesn't show them **Archive**. The Owners check is made in the same transaction as the change.
- Archiving a **Company** archives all its active Follow-ups, Done or not, in the same transaction. Each records that it was archived along with its Company, and gets a History entry that points to the Company's entry and shows its Note. Restoring the Company restores those, with an entry each, but not Follow-ups archived on their own.
- An archived Follow-up can be restored only while its Company is active. While the Company is archived, restoring the Follow-up on its own is refused with `409` (`company-archived`), whatever `version` was sent: restore the Company first.
- Archived Follow-ups disappear from every list and from the navigation count. An archived one can't be edited or marked Done (`404`). It and its History are for Admins and the Owners of its Company: any other Member gets `404`, as for any archived record.
- The **Archived view** lists archived Follow-ups too (`GET /api/archived/follow-ups`), most recently archived first, in pages (`limit` up to 100, `offset`), with whether each was archived along with its Company and whether that Company is archived. An Admin sees all of them, a Member those of the Companies they own. Each one's History is read there, and it is restored there.
- Archiving the Interaction a Follow-up came after leaves the Follow-up as it is: the link stays, marked archived (`interaction.archived`).

## Lists

Every list comes in pages (`limit` up to 100, `offset`), oldest due first, and shows only active Follow-ups at active Companies. Each lists those not Done by default, and all of them with `includeDone=true`.

- **A User's Follow-ups** (`GET /api/users/:id/follow-ups`): those for any User, a Deactivated one's included.
- **A Company's** and **a Contact person's** Follow-ups. A Contact person's include those planned before they moved, at the Company they were planned with.
- **An Interaction's** Follow-ups: the ones planned after it.
- **The navigation count** (`GET /api/follow-ups/count?today=YYYY-MM-DD`): the signed-in User's Follow-ups that aren't Done and are due on or before `today`, the browser's date.
- There is no list of every User's Follow-ups. To find one by what it says, use [Search](search.md): it finds Follow-ups by words in their description, Done ones included.

## Web app

- **My Follow-ups** lists the signed-in User's by default, with a choice of any User (Deactivated ones marked) and a toggle for Done ones. Overdue ones are highlighted by the browser's date. The navigation shows the count next to it.
- The Company and Contact person pages have a **Follow-ups** tab, and each Interaction lists the Follow-ups planned after it, with **Plan follow-up** to plan one from it.
- A Company's page with `?followUp=` (as a search result opens it) opens the Follow-ups tab with Done ones shown, loads further pages until that Follow-up is there, scrolls to it and highlights it.
- After logging an Interaction, the User's Follow-ups at that Company that aren't Done are offered, each with **Mark done**. This is an offer only.
- Those who may edit a Follow-up see **Edit** and **Mark done** (or **Undo**); everyone else sees it read-only.
- Admins and the Company's Owners see **Archive** on a Follow-up. The Archived view lists archived Follow-ups, marked when they went along with their Company, each with its History and **Restore**.

## API

Every route needs a signed-in User. The Role column is the lowest Role allowed; each route declares it next to its definition in `apps/api/src/follow-ups/routes.ts`. Editing is open to Members, but only to a Follow-up's Users, its Company's Owners and Admins. Archiving, restoring and the Archived view are open to Members, but a Member may archive and restore only the Follow-ups of companies they own, and the Archived list shows them only those.

| Method | Path                                  | Role   | Purpose                                                                                          |
| ------ | ------------------------------------- | ------ | ------------------------------------------------------------------------------------------------ |
| POST   | `/api/companies/:id/follow-ups`       | Member | Plan a Follow-up at a company                                                                    |
| GET    | `/api/companies/:id/follow-ups`       | Member | A company's Follow-ups, oldest due first (`includeDone`, `limit`, `offset`)                      |
| GET    | `/api/contact-persons/:id/follow-ups` | Member | A Contact person's Follow-ups, oldest due first (`includeDone`, `limit`, `offset`)               |
| GET    | `/api/interactions/:id/follow-ups`    | Member | The Follow-ups planned after an Interaction, oldest due first (`includeDone`, `limit`, `offset`) |
| GET    | `/api/users/:id/follow-ups`           | Member | A User's Follow-ups, oldest due first (`includeDone`, `limit`, `offset`)                         |
| GET    | `/api/follow-ups/count`               | Member | How many of the signed-in User's are not Done and due on or before `today`                       |
| GET    | `/api/follow-ups/:id`                 | Member | One Follow-up                                                                                    |
| PATCH  | `/api/follow-ups/:id`                 | Member | Edit a Follow-up, everything but its company, or mark it Done or undo that                       |
| GET    | `/api/follow-ups/:id/history`         | Member | A Follow-up's History, newest first (`limit`, `offset`)                                          |
| POST   | `/api/follow-ups/:id/archive`         | Member | Archive a Follow-up on its own (`version`, optional `note`)                                      |
| POST   | `/api/follow-ups/:id/restore`         | Member | Restore an archived Follow-up while its company is active (`version`, optional `note`)           |
| GET    | `/api/archived/follow-ups`            | Member | Archived Follow-ups, most recently archived first (`limit`, `offset`)                            |

Errors are RFC 9457 problem responses; validation errors list the offending fields. Editing a Follow-up by a User who isn't on it, isn't an Owner of its company and isn't an Admin answers `403` with the `cannot-change-follow-up` problem. Archiving or restoring one at a company a Member doesn't own answers `403` with the `role-required` problem. Restoring a Follow-up whose company is archived answers `409` with the `company-archived` problem.
