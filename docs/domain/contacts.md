# Contacts: Companies and Contact persons

## Rules

- A **company** has any number of **Contact persons**.
- A Contact person works for **exactly one** company. A job change moves the Contact person to the new company (`PATCH /api/contact-persons/:id` with `companyId`).
- The Team's own company is never a company here, and colleagues are never Contact persons: talking among the Team is not an Interaction. A Contact person who joins the Team is archived, with a Note such as "joined our team", and becomes a **User** by signing in. The two records are never linked or merged, and their past Interactions stay with their old company.
- A colleague becomes a User only by signing in once. Until then they can't be chosen anywhere the app asks for a User, such as on an Interaction.
- Nothing is deleted. Companies and Contact persons are **archived** and disappear from the app, but the data stays in the database. Archiving a company archives all its active Contact persons, Interactions, Follow-ups, Deals and Contracts in the same transaction. Each archived Contact person records whether they were archived on their own or along with their company; for those archived before History, migration 0004 inferred it from the matching `archived_at`. For now, GDPR deletion requests are handled by archiving.
- Archiving can't easily be undone, so only an **Admin** may archive at every company, and a company's **Owners** may archive it and its Contact persons (see [What Owners may do](#what-owners-may-do); ADR 0006). Any other **Member** gets `403 Forbidden` (`role-required`), and the web app doesn't show them archive buttons. Restoring and the Archived view follow the same rule (see below). Everything else here is open to every User.
- Active company names are unique (case-insensitive). An archived company's name can be reused.
- Active email addresses are unique across all Contact persons.
- Contact persons can only be added to, or moved to, an active company. The company row is locked during this, so it cannot be archived at the same moment.
- The team's calls, meetings, emails and other contact with Contact persons are logged as **Interactions**: see [interactions.md](interactions.md). An Interaction stays with its company when a Contact person moves. A Contact person archived on their own leaves their Interactions in place, named on them as archived.
- The next contact the team plans with a company is a **Follow-up**: see [follow-ups.md](follow-ups.md). A Contact person who moves or is archived stays named on their Follow-ups, marked as such, and so does a Deactivated User.

## Owners

A company's **Owners** are the Users who look after it (see `GLOSSARY.md`, Owner; ADR 0006). A company may have none, one or several, all equal: none of them is "main". Contact persons have no Owners of their own.

- Every company response lists its `owners` by name: `{ id, displayName, deactivated }`, sorted by name. The web app shows them on the company page and as a column in the Companies list, with no filter or sorting by Owner.
- Owners are chosen with `ownerIds` (a list of User ids, each named once) on `POST /api/companies` and `PATCH /api/companies/:id`. On a `PATCH` it is the full new list: leave it out to keep the Owners as they are. Changing them is an update, so it sends `version` (`409` if stale).
- Only an **Admin**, or a **Member** who is a current Owner of that company, may change its Owners, checked in the same transaction as the change. Anyone else gets `403` (`cannot-change-owners`). Sending exactly the Owners it already has changes nothing, so a Member who isn't an Owner can still edit the rest of the company.
- A Member can never make themselves an Owner (`403`, `cannot-change-owners`), on creation or later; an Admin can. On creation the Owners are checked before the name, so this `403`, and a `400` for a User who can't be added, come before a duplicate name's `409`. A Member who is an Owner may remove themselves, and any Owner or Admin may remove the last Owner.
- The User who creates a company is not made an Owner. They may name others, or none.
- Only active Users can be added: a Deactivated User, or an id that is no User, is refused with `400`, naming each at `/ownerIds/<n>`, the first place the client sent it (repeats count). An Owner who is Deactivated later stays an Owner, marked as no longer having access, until someone allowed to change the Owners removes them.
- Each Owner added or removed is listed in the company's History, one change each (`field: "owners"`), by name as it was then: a removed one as `old`, an added one as `new`. A company's creation lists the Owners it was created with.
- Owners can't be changed while the company is archived: it can't be edited then (`404`).
- The web app shows the Owner picker only to Users who may change the Owners, and never offers a Member themselves unless they already are an Owner. Everyone else sees the Owners read-only.
- Migration 0011 added Owners. Companies created before it started with none, and no History was written for them.

## Relationships

A company's **Relationships** say what it is to the Team (see `GLOSSARY.md`, Relationship): Prospect, Customer, Former customer, Partner, Supplier or Former supplier, a fixed list defined by the app. A company may have several, such as Customer and Supplier, or none. Contact persons have no Relationships of their own.

- Every company response lists its `relationships`: an array of the values `prospect`, `customer`, `former-customer`, `partner`, `supplier` and `former-supplier`, always in that order and each at most once. So does each company in the Archived view's list.
- They are set with `relationships`, the same array, on `POST /api/companies` and `PATCH /api/companies/:id`. On a `PATCH` it is the full new list: leave it out to keep them as they are, send `[]` to clear them all. A repeated value counts once, and the order sent doesn't matter. Changing them is an ordinary edit any User may make, so it sends `version` (`409` if stale).
- A company is at most one of Prospect, Customer and Former customer, and at most one of Supplier and Former supplier. Anything else is refused with `400` at `/relationships`, and a value that isn't a Relationship at `/relationships/<n>`. Partner combines with anything. The database refuses a forbidden combination too.
- Nothing sets them automatically: only a User, by hand.
- A company with none shows "Not set" on its page, in the Companies list's Relationships column and in the Archived view. "Not set" isn't a value you can pick.
- The Companies list (`GET /api/companies`) filters by Relationship with `relationship`, repeatable: `?relationship=customer&relationship=supplier`. A company matches if it has **any** of the chosen values. The value `none` matches companies without any Relationship, and combines with the others the same way (`?relationship=none&relationship=prospect`). Left out, every company matches. The filter works with `search`, and `total` and paging count only the companies that match. Any other value is `400` at `/relationship`. The Archived view's list has no such filter, and nothing sorts by Relationship.
- The web app's Companies list has the filter as a row of checkboxes, each Relationship and "Not set" (sent as `none`). Ticking one starts again from the first page.
- Each Relationship added or removed is listed in the company's History, one change each (`field: "relationships"`, the value as above): a removed one as `old`, an added one as `new`, those removed first. A company's creation lists the Relationships it was created with. Sending exactly the ones it has records nothing.
- They can't be changed while the company is archived: it can't be edited then (`404`). Archiving and restoring keep them unchanged.
- The web app's picker offers each of the two groups as a choice of one (with "None"), and Partner as a checkbox, so it can't offer a forbidden combination.
- Migration 0012 added Relationships. Companies created before it started with none, and no History was written for them.
- A company's Relationships start to follow from its Deals and sales Contracts: opening a Deal makes the company a Prospect (see [deals.md](deals.md#relationships)), a running sales Contract a Customer, or a Former customer once none is running, and a running supplier Contract a Supplier, or a Former supplier once none is running (see [contracts.md](contracts.md#relationships)). Each company response also lists `relationshipsSetByHand`, those of its Relationships still set by hand, in the same order. Migration 0015 marked every Relationship there was as set by hand, with no History.

## What Owners may do

An Owner may do everything an Admin may do for their own companies, and for those companies' Contact persons, Interactions, Follow-ups, Deals and Contracts, whatever their Role (ADR 0006): archive, restore, add a Note, see them in the Archived view, and read archived records and their History. Admins may do all of that for every company.

- The archive and restore routes are open to every User, and the API checks each request against the record: the company itself, a Contact person's company, an Interaction's or a Follow-up's company. A Member who isn't one of its Owners gets `403` (`role-required`): "Only an Admin or one of this Company's Owners can do this." A record that isn't there to archive or restore is `404` first, for everyone.
- Powers follow the **current** Owners, checked in the same transaction as the change: the Owner row is locked until the change is made. An Owner removed a moment earlier is refused, even for what they archived themselves.
- Restoring a Contact person into another company (because theirs is archived) needs an Admin's powers at both companies: the one they worked at and the one they go to. A Member without them at the chosen company gets `403` before being told it is archived or doesn't exist (`404`), so they learn nothing about it.
- An archived company keeps its Owners, and they can restore it.
- "Who am I" (`GET /api/auth/me`) lists `ownedCompanyIds`: the companies the User owns, active or archived. The web app uses it to show **Archive** to Owners on their own companies' records, and the Archived view to Admins and to every Member who owns at least one company.

## Restoring

Archived records can be **restored**: brought back into use. An Admin may restore any, and an Owner those of their own companies; any other Member gets `403 Forbidden` (`role-required`).

- The **Archived view** lists archived companies and archived Contact persons, most recently archived first and searchable, archived Interactions (see [interactions.md](interactions.md#archiving-and-restoring)) archived Follow-ups (see [follow-ups.md](follow-ups.md#archiving-and-restoring)), and archived Deals and Contracts (see [deals.md](deals.md#archiving-and-restoring) and [contracts.md](contracts.md#archiving-and-restoring)). Its lists hold only what the signed-in User may see: everything for an Admin, and for a Member the archived records of the companies they own (a Contact person by the company they worked at). A Member who owns none gets empty lists, and the web app doesn't show them the view. Each record's History can be read there, to see who archived it, before restoring it.
- Restoring a **company** also restores the Contact persons, Interactions, Follow-ups, Deals and Contracts archived along with it, in one transaction: all of them or none. Those archived on their own stay archived. Archiving or restoring a company changes none of its Relationships.
- A **Contact person** is always restored into an active company. If their own company is active, they go back there and choosing another is refused (`400`); restore them, then move them. If their company is archived, the User restoring them must choose an active company (`400` without one, `404` if the chosen one isn't active).
- A restore that would clash with an active record (a company with the same name, or a Contact person with the same email address, including one coming back along with a company) is refused with `409 Conflict` (`restore-clash`). The problem names the active record it clashes with, and nothing is restored: sort out the clash first.
- Restores send the `version` the client loaded, like every update; a stale one gets `409`.

## Notes on archiving and restoring

When archiving or restoring, an Admin or Owner can add an optional **note** saying why (`note` in the request body). It is plain text, trimmed, at most 500 characters (`400` if longer); a blank note is no note. The note is kept on the History entry, so every User can read it and nobody can change it (ADR 0005); the web app says so under the note field. A Contact person's, Interaction's or Follow-up's entry made along with their company shows the company's note. Ordinary edits take no note.

## Concurrent edits

Every record has a `version`. Updates and archives must send the version the client loaded. If someone else saved in the meantime, the API answers `409 Conflict` and the client reloads, so nobody silently overwrites a colleague's change.

## History

Every company and Contact person has a **History**: each change, who made it (a Deactivated User keeps their name, marked as no longer having access), when, and the old and new value of each changed field. Reads, searches and sign-ins are not recorded, and technical fields (`version`, timestamps) are never listed.

- Recorded: creation, edits, a Contact person's move to another company (one entry, with anything else changed in the same request), archiving and restoring. An edit that changes nothing records nothing. Restoring a Contact person into a different company is one restore entry that lists the company as changed ("Restored, into Initech (was Globex)"), not a restore plus a move.
- A company's History holds only its own changes. Its archive and restore entries list the Contact persons archived or restored along with it; each of them, and each Interaction and Follow-up archived or restored along with it, gets an entry in their own History that points to the company's.
- Each entry is written in the same transaction as its change: a change fails if its entry can't be written, and a failed change leaves no entry.
- Nobody can change or remove an entry, Admins included: a database trigger refuses `UPDATE` and `DELETE` (ADR 0005).
- History started empty when migration 0004 ran; the API reports that moment as `startsAt` and the web app says "History starts on <date>". No entries were invented for earlier changes.
- Any User may read the History of an active record. The History of an archived one is for Admins and for the Owners of its company; any other Member gets `404`, as for the record itself.

## API

Every route needs a signed-in User. The Role column is the lowest Role allowed; each route declares it next to its definition in `apps/api/src/contacts/routes.ts`. Archiving, restoring and the Archived view are open to Members, but a Member may archive and restore only at companies they own, and the Archived lists show them only those companies' records (see [What Owners may do](#what-owners-may-do)).

| Method | Path                                 | Role   | Purpose                                                                                                       |
| ------ | ------------------------------------ | ------ | ------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/companies`                     | Member | List active companies (`search`, `relationship`, `limit`, `offset`)                                           |
| POST   | `/api/companies`                     | Member | Create a company (optional `ownerIds`, `relationships`)                                                       |
| GET    | `/api/companies/:id`                 | Member | Read a company (with `contactPersonCount`)                                                                    |
| PATCH  | `/api/companies/:id`                 | Member | Update a company, its Owners and Relationships too (`version` required, optional `ownerIds`, `relationships`) |
| POST   | `/api/companies/:id/archive`         | Member | Archive a company, its Contact persons, Interactions and Follow-ups (`version`, optional `note`)              |
| GET    | `/api/companies/:id/history`         | Member | A company's History (`limit`, `offset`), newest first                                                         |
| GET    | `/api/companies/:id/contact-persons` | Member | List a company's Contact persons                                                                              |
| POST   | `/api/companies/:id/contact-persons` | Member | Add a Contact person                                                                                          |
| GET    | `/api/contact-persons/:id`           | Member | Read a Contact person                                                                                         |
| PATCH  | `/api/contact-persons/:id`           | Member | Update or move a Contact person (`version` required)                                                          |
| POST   | `/api/contact-persons/:id/archive`   | Member | Archive a Contact person (`version`, optional `note`)                                                         |
| GET    | `/api/contact-persons/:id/history`   | Member | A Contact person's History (`limit`, `offset`)                                                                |
| POST   | `/api/companies/:id/restore`         | Member | Restore a company and the records archived along with it (`version`, optional `note`)                         |
| POST   | `/api/contact-persons/:id/restore`   | Member | Restore a Contact person (`version`, `companyId` if their company is archived, optional `note`)               |
| GET    | `/api/archived/companies`            | Member | List archived companies (`search`, `limit`, `offset`)                                                         |
| GET    | `/api/archived/contact-persons`      | Member | List archived Contact persons (`search`, `limit`, `offset`)                                                   |

Errors are RFC 9457 problem responses; validation errors list the offending fields. Any route may answer `503 Service Unavailable` while Entra can't be reached for the recheck (see below); the session is kept, so trying again later works.

## Sign-in

Sign-in through Entra ID has landed (ADR 0002), so the API no longer has to stay on localhost. Hosting it beyond localhost (reverse proxy, TLS) is a separate step.

- A session ends after 60 minutes without activity.
- Every 10 minutes the server rechecks a session with Entra before answering. A User who has been disabled, deleted, unassigned from the app in Entra or removed from the CRM group becomes **Deactivated** and all their sessions end, so they lose access within 10 minutes. A **Role** change (joining or leaving the admin group) applies at once.
- When Entra's own policies make a User sign in again (after a password change, a sign-in frequency rule, revoked sessions or a new MFA requirement), the recheck ends only that session. The User is not Deactivated, and each of their other sessions ends at its own recheck if Entra refuses it too.

## Not yet

- True erasure for GDPR, including History entries (#34).
