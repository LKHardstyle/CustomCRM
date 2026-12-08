# Contacts: Companies and Contact persons

## Rules

- A **company** has any number of **Contact persons**.
- A Contact person works for **exactly one** company. A job change moves the Contact person to the new company (`PATCH /api/contact-persons/:id` with `companyId`).
- Nothing is deleted. Companies and Contact persons are **archived** and disappear from the app, but the data stays in the database. Archiving a company archives all its active Contact persons in the same transaction. Each archived Contact person records whether they were archived on their own or along with their company; for those archived before History, migration 0004 inferred it from the matching `archived_at`. For now, GDPR deletion requests are handled by archiving.
- Only an **Admin** may archive, because archiving can't easily be undone. A **Member** gets `403 Forbidden`, and the web app doesn't show them archive buttons. Everything else here is open to both Roles.
- Active company names are unique (case-insensitive). An archived company's name can be reused.
- Active email addresses are unique across all Contact persons.
- Contact persons can only be added to, or moved to, an active company. The company row is locked during this, so it cannot be archived at the same moment.

## Concurrent edits

Every record has a `version`. Updates and archives must send the version the client loaded. If someone else saved in the meantime, the API answers `409 Conflict` and the client reloads, so nobody silently overwrites a colleague's change.

## History

Every company and Contact person has a **History**: each change, who made it (a Deactivated User keeps their name, marked as no longer having access), when, and the old and new value of each changed field. Reads, searches and sign-ins are not recorded, and technical fields (`version`, timestamps) are never listed.

- Recorded: creation, edits, a Contact person's move to another company (one entry, with anything else changed in the same request) and archiving. An edit that changes nothing records nothing.
- A company's History holds only its own changes. Its archive entry lists the Contact persons archived along with it; each of them gets an entry in their own History that points to the company's.
- Each entry is written in the same transaction as its change: a change fails if its entry can't be written, and a failed change leaves no entry.
- Nobody can change or remove an entry, Admins included: a database trigger refuses `UPDATE` and `DELETE` (ADR 0005).
- History started empty when migration 0004 ran; the API reports that moment as `startsAt` and the web app says "History starts on <date>". No entries were invented for earlier changes.
- Any User may read the History of an active record. The History of an archived one is for Admins only; a Member gets `404`, as for the record itself.

## API

Every route needs a signed-in User. The Role column is the lowest Role allowed; each route declares it next to its definition in `apps/api/src/contacts/routes.ts`.

| Method | Path                                 | Role   | Purpose                                               |
| ------ | ------------------------------------ | ------ | ----------------------------------------------------- |
| GET    | `/api/companies`                     | Member | List active companies (`search`, `limit`, `offset`)   |
| POST   | `/api/companies`                     | Member | Create a company                                      |
| GET    | `/api/companies/:id`                 | Member | Read a company (with `contactPersonCount`)            |
| PATCH  | `/api/companies/:id`                 | Member | Update a company (`version` required)                 |
| POST   | `/api/companies/:id/archive`         | Admin  | Archive a company and its Contact persons             |
| GET    | `/api/companies/:id/history`         | Member | A company's History (`limit`, `offset`), newest first |
| GET    | `/api/companies/:id/contact-persons` | Member | List a company's Contact persons                      |
| POST   | `/api/companies/:id/contact-persons` | Member | Add a Contact person                                  |
| GET    | `/api/contact-persons/:id`           | Member | Read a Contact person                                 |
| PATCH  | `/api/contact-persons/:id`           | Member | Update or move a Contact person (`version` required)  |
| POST   | `/api/contact-persons/:id/archive`   | Admin  | Archive a Contact person                              |
| GET    | `/api/contact-persons/:id/history`   | Member | A Contact person's History (`limit`, `offset`)        |

Errors are RFC 9457 problem responses; validation errors list the offending fields. Any route may answer `503 Service Unavailable` while Entra can't be reached for the recheck (see below); the session is kept, so trying again later works.

## Sign-in

Sign-in through Entra ID has landed (ADR 0002), so the API no longer has to stay on localhost. Hosting it beyond localhost (reverse proxy, TLS) is a separate step.

- A session ends after 60 minutes without activity.
- Every 10 minutes the server rechecks a session with Entra before answering. A User who has been disabled, deleted, unassigned from the app in Entra or removed from the CRM group becomes **Deactivated** and all their sessions end, so they lose access within 10 minutes. A **Role** change (joining or leaving the admin group) applies at once.
- When Entra's own policies make a User sign in again (after a password change, a sign-in frequency rule, revoked sessions or a new MFA requirement), the recheck ends only that session. The User is not Deactivated, and each of their other sessions ends at its own recheck if Entra refuses it too.

## Not yet

- Restoring archived records, the Admins' Archived view, and notes on archiving and restoring (#35).
- True erasure for GDPR (#34).
