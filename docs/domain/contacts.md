# Contacts: companies and employees

## Rules

- A **company** has any number of **employees** (people).
- A person works for **exactly one** company. A job change moves the person to the new company (`PATCH /api/employees/:id` with `companyId`).
- Nothing is deleted. Companies and people are **archived** and disappear from the app, but the data stays in the database. Archiving a company archives all its active employees in the same transaction. For now, GDPR deletion requests are handled by archiving.
- Only an **Admin** may archive, because archiving can't easily be undone. A **Member** gets `403 Forbidden`, and the web app doesn't show them archive buttons. Everything else here is open to both Roles.
- Active company names are unique (case-insensitive). An archived company's name can be reused.
- Active email addresses are unique across all people.
- People can only be added to, or moved to, an active company. The company row is locked during this, so it cannot be archived at the same moment.

## Concurrent edits

Every record has a `version`. Updates and archives must send the version the client loaded. If someone else saved in the meantime, the API answers `409 Conflict` and the client reloads, so nobody silently overwrites a colleague's change.

## API

Every route needs a signed-in User. The Role column is the lowest Role allowed; each route declares it next to its definition in `apps/api/src/contacts/routes.ts`.

| Method | Path                           | Role   | Purpose                                             |
| ------ | ------------------------------ | ------ | --------------------------------------------------- |
| GET    | `/api/companies`               | Member | List active companies (`search`, `limit`, `offset`) |
| POST   | `/api/companies`               | Member | Create a company                                    |
| GET    | `/api/companies/:id`           | Member | Read a company (with `employeeCount`)               |
| PATCH  | `/api/companies/:id`           | Member | Update a company (`version` required)               |
| POST   | `/api/companies/:id/archive`   | Admin  | Archive a company and its employees                 |
| GET    | `/api/companies/:id/employees` | Member | List a company's employees                          |
| POST   | `/api/companies/:id/employees` | Member | Add an employee                                     |
| GET    | `/api/employees/:id`           | Member | Read an employee                                    |
| PATCH  | `/api/employees/:id`           | Member | Update or move an employee (`version` required)     |
| POST   | `/api/employees/:id/archive`   | Admin  | Archive an employee                                 |

Errors are RFC 9457 problem responses; validation errors list the offending fields.

## Not yet

- Sessions end after 60 minutes without activity, but the 10-minute recheck with Entra is still to come, so a User who loses access keeps it until their session ends. Until the recheck lands, **the API must not be exposed beyond localhost.**
- Audit trail of who changed what.
- Restoring archived records and true erasure for GDPR.
