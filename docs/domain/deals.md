# Deals

A **Deal** is an attempt by the Team to sell one or more **Products** to exactly one **Company**. While it is **open** it stands in a **Stage** of the pipeline; it ends **won** or **lost** as a whole. See `GLOSSARY.md` for the terms, [catalogue.md](catalogue.md) for Products and Stages, and #81 for the whole of Deals and Contracts.

## Rules

- A Deal has:
  - exactly one **Company**, which never changes;
  - a **title**: trimmed, 1–200 characters (`400` otherwise);
  - one or more **Users** it is for;
  - an **expected close date**, required: a calendar day (`YYYY-MM-DD`) with no time of day;
  - while open, a **Stage**;
  - one or more **lines**, one per Product: the Product, a **quantity** and the **price** the Product had when the line was added;
  - optionally a **Discount**;
  - its **state**: `open`, `won` or `lost`, and once won or lost, who decided it and when (`decided`);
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

## Winning

- Only an **Admin** or a current **Owner** of the Deal's Company wins an open Deal (`POST /api/deals/:id/win`), as a whole, checked in the same transaction (ADR 0006). It takes `version`, `term` (`ongoing` or `one-time`) and an optional `startDate` (a calendar day; the server's today, its UTC day, if left out). Anyone else gets `403` (`cannot-decide-deal`).
- A Deal is won as a whole. Users first remove the lines the Company didn't take (`PATCH`), then win it. A Deal with no lines is `400` at `/lines`; the API never lets a Deal lose its last line, so this is a safeguard rather than something a client meets.
- In one transaction, winning:
  - marks the Deal won: it leaves its Stage (`stage: null`) and says who won it and when (`decided: { by, at }`);
  - creates a **sales Contract** with the Deal's lines, their quantities and the prices they kept (a Product repriced or retired since changes nothing), and its Discount, of the `term` asked for and starting on `startDate`, linked to the Deal (`deal: { id, title }` on the Contract; see [contracts.md](contracts.md)). It is created by the User who won the Deal;
  - recomputes the Company's Relationships with the Deal as the cause.
- The `403`, `409` (`deal-decided`, then `stale-version`) and `404` rules are those of losing, below.

## Losing

- Only an **Admin** or a current **Owner** of the Deal's Company loses an open Deal (`POST /api/deals/:id/lose`, with `version`), checked in the same transaction (ADR 0006). Anyone else, even a User the Deal is for, gets `403` (`cannot-decide-deal`), and the web app tells them to ask an Owner.
- A lost Deal leaves its Stage (`stage: null`) and says who lost it and when (`decided: { by, at }`).
- A won or lost Deal stays as it was, and is never reopened: trying again is a new Deal. Editing it, moving it to a Stage or losing it again is `409` (`deal-decided`). That check comes before the `version` check, so a client with an old copy learns that it was decided; a stale `version` on an open Deal is `409` (`stale-version`).
- A Deal at an archived Company, an archived Deal, or no Deal at all, is `404`.

## Relationships

A Company's **Relationships** follow from its Deals and Contracts (ADR 0007); no User sets them (see [contacts.md](contacts.md#relationships)). The Relationships module recomputes them, in the transaction that changes a Deal, with that Deal as the **cause** and the User who changed it as the author.

- Opening a Deal makes its Company a **Prospect** if it has never had a sales Contract (see [contracts.md](contracts.md#relationships)). Any other sales Relationship set by hand (Customer, Former customer) is replaced. A Company that has had a sales Contract stays a Customer or Former customer.
- Winning a Deal makes its Company a **Customer** while the new Contract runs: a Prospect becomes a Customer, and so does a Former customer whose win-back Deal is won. A Contract starting later counts for nothing until that day, so a Prospect whose Deal is won into one has no sales Relationship until then (the expiry sweep brings it up to date on the day).
- Losing a Deal recomputes them: a Prospect whose last open Deal is lost has no sales Relationship left, while one with another open Deal stays a Prospect.
- A group in which a Company has no Deal or Contract that counts keeps its Relationships as they were set by hand before Deals and Contracts, and loses any that followed from its Deals and Contracts.
- A Deal archived on its own counts for nothing (see [Archiving and restoring](#archiving-and-restoring)).
- Each Relationship is **set by hand** or **follows from records**. Every Relationship there was before Deals came through set by hand. Company responses list those still set by hand as `relationshipsSetByHand`, and the web app marks them. A Prospect set by hand that a Deal then makes a Prospect follows from records from then on, and the CRM records that in an `edited` entry of its own in the Company's History (author `null`, shown as **CRM**), with the Deal or Contract that confirmed it as the cause and one change per value under `relationshipsSetByHand` (`old` the value, `new` null). If the same change also adds or removes a Relationship, that keeps its own entry by the User who made the change.
- Each change is an `edited` entry in the Company's History by the User who changed the Deal, listing the Relationships removed and added, with `cause: { "kind": "deal", "id": … }`. Entries from before Deals and Contracts, when Users set Relationships by hand, have `cause: null`. Editing a Deal changes no Relationship.

## History

Each Deal has its own **History**, newest first (`GET /api/deals/:id/history`, `limit` up to 100, `offset`).

- Opening it is a `created` entry by the User who opened it, listing `title`, `expectedCloseDate`, `stage` (by name), `discount` if it has one, and each User and line.
- Each edit that changes something is an `edited` entry by the User who made it, with each changed field's old and new value: `title`, `expectedCloseDate`, `stage` (by its name at the time) and `discount` (`12.5%` for a percentage, the amount in the minor unit such as `500` for an amount).
- Each User added or removed is a change of its own (`users`), by name as it was then. So is each line added, removed or given another quantity (`lines`), written as `Licence × 2.5`: a removed one as the old value, an added one as the new, and a changed one as both.
- Winning or losing it is an `edited` entry by the User who decided it, with `state` from `open` to `won` or `lost` and `stage` from its name to nothing. The Contract won from it has its own History, starting with a `created` entry by the same User.
- Archiving and restoring it are `archived` and `restored` entries by the Admin or Owner who did it, with their Note. One made along with its Company points to the Company's entry (`alongWithCompany`) and shows the Company's Note.
- As for every History, nobody can change or remove an entry once it is written (ADR 0005).

## Archiving and restoring

- An **Admin**, or an **Owner** of its Company, archives a Deal on its own (`POST /api/deals/:id/archive`) or restores it (`POST /api/deals/:id/restore`), open, won or lost, with the `version` it was loaded at (`409` if stale) and an optional Note (at most 500 characters, `400` if longer; see [contacts.md](contacts.md#notes-on-archiving-and-restoring)). Any other Member gets `403` (`role-required`), including the Users it is for. The Owners check is made in the same transaction as the change. Archiving or restoring it changes nothing else about it: a lost Deal stays lost.
- A Deal archived on its own **stops counting** for its Company's Relationships, which are recomputed with it as the cause: a Prospect whose only open Deal it was has no sales Relationship left. Restoring it recomputes them again, so that Company is a Prospect again.
- Archiving a **Company** archives all its active Deals in the same transaction. Each records that it was archived along with its Company, and gets a History entry that points to the Company's entry and shows its Note. A Deal archived along with its Company counts as it did before, so the Company's Relationships don't change. Restoring the Company restores those, with an entry each, but not Deals archived on their own, and again changes no Relationship.
- A Deal can't be restored on its own while its Company is archived (`409`, `company-archived`, whatever the version): restore the Company.
- Archived Deals disappear from the pipeline and the Company's Deals. An archived one can't be edited, moved or lost (`404`). It and its History are for Admins and the Owners of its Company: any other Member gets `404`, as for any archived record.
- The **Archived view** lists archived Deals too (`GET /api/archived/deals`), most recently archived first, in pages (`limit` up to 100, `offset`), with whether each was archived along with its Company and whether that Company is archived. An Admin sees all of them, a Member those of the Companies they own.

## Lists

- **The pipeline** (`GET /api/deals`): active Deals at active Companies, open ones unless `state` asks for others (`open`, `won`, `lost`, repeatable: `state=won&state=lost`). `stageId` narrows to the Deals in one Stage (so open ones only), `userId` to the Deals one User is for. In pages (`limit` up to 100, `offset`), with `total` counting them all: the open ones first, by Stage in the Stages' order and then by expected close date; then the won and lost ones, most recently decided first.
  - `stages` lists every Stage, in order, with `count` and `total` (the sum of the Deals' totals, in the minor unit) of the Deals asked for that stand in it, across all pages. A Stage nobody stands in shows `0`. Won and lost Deals stand in none.
- **A Company's Deals** (`GET /api/companies/:id/deals`): active ones, newest first, in pages (`limit` up to 100, `offset`), at an active Company (`404` otherwise).

## Web app

- The **Pipeline** page, in the navigation, shows the open Deals in a column per Stage, each with its count and total, and each Deal with its Company, expected close date, Users and total. **My Deals** narrows it to the signed-in User's Deals. Below, **Won and lost** lists the decided Deals, most recent first. With `?stage=` in its URL, as a Stage shortcut in Search opens it, it shows only that Stage's column and no won or lost Deals, with a link to every Stage.
- The Company page has a **Deals** tab listing the Company's Deals, each with its title, Stage, expected close date, Users and total, and **Open deal**.
- The Deal form asks for the title, the expected close date, the Stage, the Users, the lines (a Product and a quantity each, showing each line's price and amount) and the Discount (none, a percentage or an amount). It shows the subtotal, the Discount and the total as the User types, worked out as the API does.
- A Company's Owners and Admins see **Win** and **Lose** on each open Deal. **Win** asks whether the Contract is ongoing or one-time and for its start date (today unless changed), and reminds them to remove the lines the Company didn't take first; **Lose** asks for confirmation. Nobody else sees either; if the API refuses anyway, the web app says to ask an Owner. A won or lost Deal shows neither Edit, Win nor Lose.
- A Company's Owners and Admins see **Archive** on every Deal, open, won or lost, which asks for confirmation and an optional Note. The **Archived view** has a **Deals** tab listing archived Deals, marked when they went along with their Company, each with its History and **Restore**; one whose Company is archived sends the User to restore the Company first.
- **Edit** opens the same form on an open Deal, with retired Products and Deactivated Users already on it kept and marked. **History** shows the Deal's History, the Discount amount in the currency.

## API

Every route needs a signed-in User. The Role column is the lowest Role allowed; each route declares it next to its definition in `apps/api/src/deals/routes.ts`.

| Method | Path                       | Role   | Purpose                                                                                |
| ------ | -------------------------- | ------ | -------------------------------------------------------------------------------------- |
| POST   | `/api/companies/:id/deals` | Member | Open a Deal at a company                                                               |
| GET    | `/api/companies/:id/deals` | Member | A company's Deals, newest first (`limit`, `offset`)                                    |
| GET    | `/api/deals`               | Member | The pipeline, and won and lost Deals (`state`, `stageId`, `userId`, `limit`, `offset`) |
| GET    | `/api/deals/:id`           | Member | One Deal, with its totals                                                              |
| PATCH  | `/api/deals/:id`           | Member | Edit an open Deal or move it to another Stage (`version`)                              |
| POST   | `/api/deals/:id/win`       | Member | Win an open Deal into a sales Contract (Owners and Admins, `version`, `term`)          |
| POST   | `/api/deals/:id/lose`      | Member | Lose an open Deal (Owners and Admins, `version`)                                       |
| POST   | `/api/deals/:id/archive`   | Member | Archive a Deal on its own (Owners and Admins, `version`, optional `note`)              |
| POST   | `/api/deals/:id/restore`   | Member | Restore an archived Deal (Owners and Admins, `version`, optional `note`)               |
| GET    | `/api/archived/deals`      | Member | The Archived view's Deals of the companies one may see (`limit`, `offset`)             |
| GET    | `/api/deals/:id/history`   | Member | A Deal's History, newest first (`limit`, `offset`)                                     |

Errors are RFC 9457 problem responses; validation errors list the offending fields. A stale `version` answers `409` with the `stale-version` problem.
