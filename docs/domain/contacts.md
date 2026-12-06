# Contacts: companies and employees

## Rules

- A **company** has any number of **employees** (people).
- A person works for **exactly one** company. A job change moves the person to the new company (`PATCH /api/employees/:id` with `companyId`).
- Nothing is deleted. Companies and people are **archived** and disappear from the app, but the data stays in the database. Archiving a company archives all its active employees in the same transaction. For now, GDPR deletion requests are handled by archiving.
- Active company names are unique (case-insensitive). An archived company's name can be reused.
- Active email addresses are unique across all people.
- People can only be added to, or moved to, an active company. The company row is locked during this, so it cannot be archived at the same moment.

## Concurrent edits

Every record has a `version`. Updates and archives must send the version the client loaded. If someone else saved in the meantime, the API answers `409 Conflict` and the client reloads, so nobody silently overwrites a colleague's change.

## API

| Method | Path                           | Purpose                                             |
| ------ | ------------------------------ | --------------------------------------------------- |
| GET    | `/api/companies`               | List active companies (`search`, `limit`, `offset`) |
| POST   | `/api/companies`               | Create a company                                    |
| GET    | `/api/companies/:id`           | Read a company (with `employeeCount`)               |
| PATCH  | `/api/companies/:id`           | Update a company (`version` required)               |
| POST   | `/api/companies/:id/archive`   | Archive a company and its employees                 |
| GET    | `/api/companies/:id/employees` | List a company's employees                          |
| POST   | `/api/companies/:id/employees` | Add an employee                                     |
| GET    | `/api/employees/:id`           | Read an employee                                    |
| PATCH  | `/api/employees/:id`           | Update or move an employee (`version` required)     |
| POST   | `/api/employees/:id/archive`   | Archive an employee                                 |

Errors are RFC 9457 problem responses; validation errors list the offending fields.

## Not yet

- Authentication and permissions: **the API must not be exposed beyond localhost until sign-in lands.**
- Audit trail of who changed what.
- Restoring archived records and true erasure for GDPR.
