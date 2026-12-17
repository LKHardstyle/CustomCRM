# Deals

A **Deal** is an attempt by the Team to sell one or more **Products** to exactly one **Company**. While it is **open** it stands in a **Stage** of the pipeline; it ends **won** or **lost** as a whole. See `GLOSSARY.md` for the terms, [catalogue.md](catalogue.md) for Products and Stages, and #81 for the whole of Deals and Contracts. Winning and losing, the pipeline, and archiving come with later tickets.

## Rules

- A Deal has:
  - exactly one **Company**, which never changes;
  - a **title**: trimmed, 1–200 characters (`400` otherwise);
  - one or more **Users** it is for;
  - an **expected close date**, required: a calendar day (`YYYY-MM-DD`) with no time of day;
  - while open, a **Stage**;
  - one or more **lines**, one per Product: the Product, a **quantity** and the **price** the Product had when the line was added;
  - optionally a **Discount**;
  - its **state**: `open`, `won` or `lost`;
  - who opened it and when, and `version`.
- Any User opens a Deal (`POST /api/companies/:id/deals`) at an active Company (`404` otherwise). It is for the User opening it unless `userIds` says otherwise, and starts in the first Stage unless `stageId` says otherwise.
- Every User named must be active, not **Deactivated**, and every Product active, not **retired**; a Stage must exist. Otherwise the API answers `400`, naming each offending one at its place (`/userIds/1`, `/lines/0/productId`, `/stageId`). Naming a User twice names them once; naming a Product on two lines is `400` at the second line's `/lines/1/productId`.
- A quantity is a positive number with up to three decimals (`2.5`), at most 999,999,999.999 (`400` at `/lines/0/quantity` otherwise).
- The Company, the Users and the Products are locked while a Deal is opened or edited, so none can be archived, Deactivated or retired in between.

## Money and the Discount

- Every amount is an integer in the minor unit of the CRM's one currency (see [catalogue.md](catalogue.md#money)), which each Deal carries as `currency`.
- Each line's `amount` is price × quantity, **rounded half up** to the minor unit. The `subtotal` is the sum of the lines' amounts.
- A Discount is `{ "kind": "percent", "value": 12.5 }` (more than 0, at most 100, up to two decimals) or `{ "kind": "amount", "value": 5000 }` (a positive whole amount in the minor unit), or `null`. Anything else is `400` at `/discount/value` or `/discount/kind`.
- `discountAmount` is what the Discount takes off: a percentage of the subtotal rounded half up, or the amount, but never more than the subtotal. `total` is the subtotal minus that, so never below zero.
- A percentage stays a percentage and an amount stays the same amount when the lines change. The amounts are worked out when the Deal is read, never stored.
- A line keeps the price its Product had when the line was added: repricing the Product changes no Deal. The price is never edited; a Product removed from a Deal and added again takes its price at that moment.

## Editing and moving

- Any User edits an open Deal (`PATCH /api/deals/:id`) at an active Company (`404` otherwise): `title`, `expectedCloseDate`, `userIds` (at least one), `stageId` (any Stage, forwards or back), `lines` (all of them, replacing those there were) and `discount` (`null` removes it). Fields left out stay as they are. Never editable: its Company, who opened it and when, and a line's price.
- An edit sends the `version` it was loaded at, and gets `409` (`stale-version`) if someone changed the Deal since. An edit that changes nothing writes nothing: no new version and no History entry.
- An edit is checked as opening is, except that Users and Products already on the Deal may stay though they have since been Deactivated or retired. They are shown marked as such (`deactivated`, `retired`).
- A Stage an open Deal stands in can't be removed (`409`, `cannot-remove-stage`): the Deal refers to it with `on delete restrict`.

## Relationships

A Company's **Relationships** start to follow from its Deals (ADR 0007). The Relationships module recomputes them, in the transaction that changes a Deal, with that Deal as the **cause** and the User who changed it as the author.

- Opening a Deal makes its Company a **Prospect** if it has never had a sales Contract (see [contracts.md](contracts.md#relationships)). Any other sales Relationship set by hand (Customer, Former customer) is replaced. A Company that has had a sales Contract stays a Customer or Former customer.
- A group in which a Company has no Deal or Contract keeps its Relationships as they were set by hand: today the supplier group (Supplier, Former supplier) and Partner always do, as does the sales group of a Company without a Deal or sales Contract.
- Each Relationship is **set by hand** or **follows from records**. Every Relationship there was before Deals came through set by hand. Company responses list those still set by hand as `relationshipsSetByHand`; the web app doesn't show it yet. A Prospect set by hand that a Deal then makes a Prospect follows from records from then on, with no History entry, since nothing about its value changed.
- Each change is an `edited` entry in the Company's History by the User who changed the Deal, listing the Relationships removed and added, with `cause: { "kind": "deal", "id": … }`. Entries made by hand have `cause: null`. Editing a Deal changes no Relationship.
- Until ticket "Relationships become read-only", Users can still set a Company's Relationships by hand on the Company, whatever its Deals.

## History

Each Deal has its own **History**, newest first (`GET /api/deals/:id/history`, `limit` up to 100, `offset`).

- Opening it is a `created` entry by the User who opened it, listing `title`, `expectedCloseDate`, `stage` (by name), `discount` if it has one, and each User and line.
- Each edit that changes something is an `edited` entry by the User who made it, with each changed field's old and new value: `title`, `expectedCloseDate`, `stage` (by its name at the time) and `discount` (`12.5%` for a percentage, the amount in the minor unit such as `500` for an amount).
- Each User added or removed is a change of its own (`users`), by name as it was then. So is each line added, removed or given another quantity (`lines`), written as `Licence × 2.5`: a removed one as the old value, an added one as the new, and a changed one as both.
- As for every History, nobody can change or remove an entry once it is written (ADR 0005).

## Lists

- **A Company's Deals** (`GET /api/companies/:id/deals`): newest first, in pages (`limit` up to 100, `offset`), at an active Company (`404` otherwise).

## Web app

- The Company page has a **Deals** tab listing the Company's Deals, each with its title, Stage, expected close date, Users and total, and **Open deal**.
- The Deal form asks for the title, the expected close date, the Stage, the Users, the lines (a Product and a quantity each, showing each line's price and amount) and the Discount (none, a percentage or an amount). It shows the subtotal, the Discount and the total as the User types, worked out as the API does.
- **Edit** opens the same form on an open Deal, with retired Products and Deactivated Users already on it kept and marked. **History** shows the Deal's History, the Discount amount in the currency.

## API

Every route needs a signed-in User. The Role column is the lowest Role allowed; each route declares it next to its definition in `apps/api/src/deals/routes.ts`.

| Method | Path                       | Role   | Purpose                                                   |
| ------ | -------------------------- | ------ | --------------------------------------------------------- |
| POST   | `/api/companies/:id/deals` | Member | Open a Deal at a company                                  |
| GET    | `/api/companies/:id/deals` | Member | A company's Deals, newest first (`limit`, `offset`)       |
| GET    | `/api/deals/:id`           | Member | One Deal, with its totals                                 |
| PATCH  | `/api/deals/:id`           | Member | Edit an open Deal or move it to another Stage (`version`) |
| GET    | `/api/deals/:id/history`   | Member | A Deal's History, newest first (`limit`, `offset`)        |

Errors are RFC 9457 problem responses; validation errors list the offending fields. A stale `version` answers `409` with the `stale-version` problem.
