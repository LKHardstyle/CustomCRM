# Contracts

A **Contract** is an agreement between the Team and exactly one **Company** (see `GLOSSARY.md`). A **sales Contract** sells **Products**; winning a Deal creates one (see [deals.md](deals.md#winning)), and one is entered by hand for a Company that bought before Deals existed. A **supplier Contract** lists the **Supplies** the Team buys from a Supplier, each at the price agreed with it. A **partnership Contract** says what a partnership with the Company is about and what it accomplishes. See #81 for the whole of Deals and Contracts, [deals.md](deals.md) for Deals, and [catalogue.md](catalogue.md) for Products, Supplies and the one-time period.

## Rules

- A sales Contract has:
  - exactly one **Company**, which never changes;
  - its `kind`, `sales`;
  - its **term**: `ongoing` (it runs until its last line is removed) or `one-time` (a single purchase that counts as running for the one-time period);
  - a **start date**, a calendar day (`YYYY-MM-DD`) with no time of day;
  - once ended, an **end date** (`endDate`);
  - if one-time, `runsUntil`, the last day it runs;
  - one or more **lines**, one per Product: the Product, a **quantity** and the **price** the Product had when the line was added (an ended ongoing Contract has none);
  - optionally a **Discount**;
  - if it was won from a Deal, that Deal (`deal: { id, title }`; `null` for one entered by hand);
  - who entered it and when, and `version`.
- A partnership Contract has:
  - exactly one **Company**, which never changes;
  - its `kind`, `partnership`;
  - a **start date**, and once ended, an **end date**;
  - `about`, what the partnership is about, and `accomplishes`, what it accomplishes: each required, trimmed, at most 2,000 characters;
  - who entered it and when, and `version`;
  - no term, no lines and no Discount, and so no amounts.
- Only the Company's current **Owners** and **Admins** may enter, edit, end, archive and restore its Contracts (ADR 0006, ADR 0007), checked in the same transaction as the change. Any other Member gets `403` (`role-required`). Any User may read them.
- A Contract is entered (`POST /api/companies/:id/contracts`) at an active Company (`404` otherwise) with `kind: "sales"`, `term`, `startDate`, `lines` and an optional `discount`. Every Product must be active, not retired (`400` at `/lines/0/productId` otherwise). Lines, quantities and the Discount follow the rules of Deals: a quantity has up to three decimals, a Product is on one line only, at most 100 lines (see [deals.md](deals.md#money-and-the-discount)).
- A Contract won from a Deal is a sales Contract like any other once it exists: it is edited, ended and counted the same way.
- A partnership Contract is entered with `kind: "partnership"`, `startDate`, `about` and `accomplishes`. Sending `term`, `lines` or `discount` with it is `400`.
- The start date may be in the past, for a Company that bought before Deals existed, or in the future.

## Supplier Contracts

- A supplier Contract (`kind: "supplier"`) works like a sales Contract, with a term, a start date, lines and an optional Discount, except that each line is a **Supply**, a **quantity** (in the Supply's unit) and the **price** agreed with that Supplier, per unit. It is entered with `lines: [{ "supplyId", "quantity", "price" }]`; each line's response names its Supply with its primary name and unit.
- A Supply that doesn't exist is `400` at `/lines/<n>/supplyId`, and a Supply is on one line only. A Product line on a supplier Contract is `400` at `/lines/<n>/productId`, and a Supply line on a sales Contract `400` at `/lines/<n>/supplyId`; a price on a sales line is `400` at `/lines/<n>/price`, since it keeps its Product's.
- Unlike a sales line's, a supplier line's price changes: Owners and Admins send the new price with the line on an edit. The old price stays in the Contract's History.
- Owners and Admins add a new Supply, or another name for one, while entering or editing it (see [catalogue.md](catalogue.md#supplies)).

## Running

- `running` says whether a Contract runs on the server's **today**, the UTC calendar day of the server's clock:
  - an **ongoing** Contract runs from its start date until the day before its end date;
  - a **one-time** Contract runs from its start date to `runsUntil`, both included;
  - a **partnership** Contract runs from its start date until the day before it was ended by hand;
  - a Contract whose start date hasn't come yet isn't running, and counts for nothing until that day;
  - a Contract that ended on its start date (an ongoing one emptied before it started, or a partnership ended on its first day) never ran, and counts for nothing, on that day and after;
  - a Contract of any kind archived on its own counts for nothing, whatever its dates (see [Archiving and restoring](#archiving-and-restoring)).
- A one-time Contract's `runsUntil` is the day before its start date plus the **one-time period** as it is when the Contract is entered: 12 months from 2026-01-15 runs until 2027-01-14; 6 months from 31 August runs until 27 February (the end of a shorter month counts as the same day). Changing the period later moves no Contract. Changing a one-time Contract's start date recomputes `runsUntil` with the period as it is then.

## Money and the Discount

As on Deals: every amount is an integer in the minor unit of the one currency (`currency`); each line's `amount` is price × quantity rounded half up, `subtotal` their sum, `discountAmount` what the Discount takes off (never more than the subtotal) and `total` what is left, never below zero. A percentage stays a percentage and an amount stays the same amount when the lines change. See [deals.md](deals.md#money-and-the-discount).

## Editing and ending

- An Owner or Admin edits a Contract (`PATCH /api/contracts/:id`) at an active Company (`404` otherwise): `startDate`, `lines` (all of them, replacing those there were) and `discount` (`null` removes it). Fields left out stay as they are. Never editable: its Company, its kind, its term, who entered it, and a line's price.
- A line's price is never edited. A Product that stays on the Contract keeps its line's price, and may stay though it has since been retired; a Product added, or removed and added again in a later edit, takes its price at that moment.
- On a supplier Contract, `lines` carries each line's price, so an edit may change a price as well as add, remove or change the quantity of a line.
- Removing the last line of an **ongoing** Contract (`lines: []`) **ends** it that day: its `endDate` is today (or its start date, if that is later), and it no longer runs. An ended Contract can't be changed any more, so adding a line to it is `409` (`contract-ended`); enter a new Contract instead.
- A **one-time** Contract keeps at least one line (`400` at `/lines`); it ends only by its period.
- A **partnership** Contract is edited the same way, with `startDate`, `about` and `accomplishes`; `lines` or `discount` on it is `400`, as `about` or `accomplishes` on a sales or supplier Contract is.
- An Owner or Admin **ends** a partnership Contract by hand (`POST /api/contracts/:id/end`) with its `version` and an `endDate` no earlier than its start date (`400` at `/endDate` otherwise), which may be a later day. It doesn't run on its end date (the expiry sweep recomputes the Company's Relationships on that day), and can't be changed or ended again afterwards (`409`, `contract-ended`). Ending any other Contract this way is `400`: an ongoing Contract ends when its last line is removed, and a one-time one by its period.
- An edit sends the `version` it was loaded at, and gets `409` (`stale-version`) if someone changed the Contract since. The `403` comes before that. An edit that changes nothing writes nothing: no new version and no History entry.
- The Company, the Owners and the Products are locked while a Contract is entered or edited, so none can be archived, stop being an Owner, or be retired in between.

## Relationships

A Company's sales Relationships follow from its sales Contracts and Deals, its supplier Relationships from its supplier Contracts, and Partner from its partnership Contracts (ADR 0007). Entering, editing or ending a Contract recomputes them in the same transaction, with the Contract as the **cause** and the User who changed it as the author.

- A Company is a **Customer** while a sales Contract of it is running.
- It is a **Former customer** once a sales Contract has started and none is running: an ongoing one has ended, or a one-time one has run past `runsUntil`. That holds while it has an open Deal too: a win-back isn't a Prospect.
- A Company that has had a sales Contract is never a **Prospect**. One with an open Deal and no started sales Contract is.
- A Company is a **Supplier** while a supplier Contract of it is running, and a **Former supplier** once one has started and none is running. Supplier Contracts never change the sales Relationships, nor sales Contracts the supplier ones.
- A Contract whose start date hasn't come yet counts for nothing: a Company whose only sales Contract starts tomorrow keeps its sales Relationships as they are. Moving the only running sales Contract's start date past today takes Customer away, as for Partner below. Relationships are judged on the day of the change, and the expiry sweep (below) brings them up to date when a start date or an end date arrives or a one-time Contract runs out with nobody changing anything.
- A Company is a **Partner** while a partnership Contract of it is running. Once one has started and none is running it is no Partner; there is no Former partner. Moving the only running partnership Contract's start date past today takes Partner away too.
- As for Deals, a group in which a Company has no Deal or started Contract that counts keeps what was set by hand and loses what followed from records, and once it has one the rules replace the hand-set value. Where the rules give the same value as the one set by hand, in any group, it stays and stops being set by hand, and the CRM records that, as [contacts.md](contacts.md) describes. Each change is an `edited` entry in the Company's History listing the Relationships removed and added, with `cause: { "kind": "contract", "id": … }`.

## The expiry sweep

Relationships are stored, but a Contract can start or stop running with nobody changing anything: a one-time Contract runs out after `runsUntil`, a Contract entered for a later day starts on it, and a Contract ended for a later day ends on it. The **expiry sweep**, the CRM's first background job, catches up with time.

- The server runs it at startup and then every hour. A run that fails is logged, and the next runs as planned.
- It recomputes the Relationships of every Company that has a Contract whose start date has come and that isn't archived on its own, archived Companies included (a Relationship says nothing about whether a Company is archived). Each Company is recomputed in its own transaction, holding its lock as every recompute does.
- A change it makes is an `edited` entry in the Company's History with **no author** (`author: null`, shown as **CRM**) and, as `cause`, the Company's Contract whose start, end or period passed most recently, never one archived on its own.
- It writes only what differs, so running it twice changes nothing the second time. Between a period running out and the next run, a Company's Relationships may be up to an hour behind; any recompute for that Company in the meantime, such as editing another of its Contracts, catches it up early (by the User who made that change), and the sweep then has nothing left to do.
- Today is the server's UTC day, as for everything else here: a one-time Contract that runs until 2027-01-14 stops counting at the first run after midnight UTC.
- Only the CRM writes entries with no author: the sweep, and the entry saying a Relationship set by hand now follows from records. The database refuses one that isn't a Company's `edited` entry with a cause.

## History

Each Contract has its own **History**, newest first (`GET /api/contracts/:id/history`, `limit` up to 100, `offset`).

- Entering it, or winning the Deal it comes from, is a `created` entry by the User who did, listing `kind`, `term`, `startDate`, `runsUntil` if one-time, `discount` if it has one, and each line; or, for a partnership Contract, `kind`, `startDate`, `about` and `accomplishes`.
- Each edit that changes something is an `edited` entry by the User who made it, with each changed field's old and new value: `startDate`, `runsUntil`, `endDate`, `about`, `accomplishes` and `discount` (`12.5%` for a percentage, the amount in the minor unit such as `500` for an amount).
- Each line added, removed or given another quantity is a change of its own (`lines`), written as `Licence × 2.5`, as on Deals.
- On a supplier Contract each line added, removed, or given another quantity or price is a change of its own (`supplies`), written with its price in the minor unit: `Printer paper × 10 at 450`. A price changed from 4.50 to 4.80 is `old: "Printer paper × 10 at 450"`, `new: "Printer paper × 10 at 480"`.
- Archiving and restoring it are `archived` and `restored` entries by the Admin or Owner who did it, with their Note. One made along with its Company points to the Company's entry (`alongWithCompany`) and shows the Company's Note.
- As for every History, nobody can change or remove an entry once it is written (ADR 0005).

## Archiving and restoring

These work alike for Contracts of every kind, since they share one table.

- An **Admin**, or an **Owner** of its Company, archives a Contract on its own (`POST /api/contracts/:id/archive`) or restores it (`POST /api/contracts/:id/restore`), running or ended, with the `version` it was loaded at (`409` if stale) and an optional Note (at most 500 characters, `400` if longer). Any other Member gets `403` (`role-required`). The Owners check is made in the same transaction as the change.
- A Contract archived on its own **stops counting** for its Company's Relationships, as if it had never been entered, and they are recomputed with it as the cause. A Customer whose only sales Contract it was has no sales Relationship left; one that also has an ended sales Contract becomes a Former customer. Likewise a Supplier whose only supplier Contract it was has no supplier Relationship left, and a Partner whose only partnership Contract it was is no longer a Partner. Restoring it recomputes them again.
- Archiving a **Company** archives all its active Contracts in the same transaction, each with a History entry that points to the Company's. A Contract archived along with its Company counts as it did before, so the Company's Relationships don't change. Restoring the Company restores those, but not Contracts archived on their own, and again changes no Relationship.
- A Contract can't be restored on its own while its Company is archived (`409`, `company-archived`, whatever the version): restore the Company.
- Archived Contracts disappear from the Company's Contracts. An archived one can't be edited (`404`). It and its History are for Admins and the Owners of its Company: any other Member gets `404`.
- The **Archived view** lists archived Contracts too (`GET /api/archived/contracts`), most recently archived first, in pages (`limit` up to 100, `offset`), with whether each was archived along with its Company and whether that Company is archived. An Admin sees all of them, a Member those of the Companies they own.

## Lists

- **A Company's Contracts** (`GET /api/companies/:id/contracts`): active ones, running and ended, newest start date first, in pages (`limit` up to 100, `offset`), at an active Company (`404` otherwise).

## Web app

- The Company page has a **Contracts** tab listing the Company's Contracts, each with its term, start date, end date or `runsUntil`, whether it is running or ended, its lines and its total; a partnership Contract shows what it is about and what it accomplishes instead. One won from a Deal names the Deal ("Won from the Deal …") and offers **Deal history**, which shows that Deal's History in place.
- Owners and Admins see **Enter contract**, which opens the Contract form, first asking its **Kind** (sales, supplier or partnership). The sales Contract form has the term (ongoing or one-time), the start date, the lines (a Product and a quantity each, showing each line's price and amount) and the Discount, with the subtotal, Discount and total worked out as the User types. **Edit** opens the same form on a Contract that hasn't ended, without the kind or term; a one-time Contract can't lose its last line. Removing every line of an ongoing Contract ends it.
- The supplier Contract form has the same term, start date and Discount, and lines of a Supply, a quantity and a price each. The **Supply picker** finds Supplies by any of their names. When what was typed names no Supply, it offers **Add Supply** (a new Supply under that name, asking its unit) and **Add as another name** (find the Supply by another name, and add what was typed to it). Either way the Supply goes on the line. The list shows each supplier line as `Printer paper × 10 box at €4.50`, and History shows the prices in the currency.
- The partnership Contract form takes the start date, About and Accomplishes. **End** on a partnership Contract that hasn't ended asks for its end date, today unless the User chooses another, and refuses a day before it started.
- Owners and Admins see **Archive** on every Contract, of every kind, which asks for confirmation and an optional Note. The **Archived view** has a **Contracts** tab listing archived Contracts of every kind, marked when they went along with their Company, each with its History and **Restore**; one whose Company is archived sends the User to restore the Company first.
- Other Members see the same list, read-only, with a note that only the Company's Owners and Admins can enter and change Contracts. Everyone can open a Contract's **History**.
- In the Company's History, an entry the CRM made shows **CRM** as its author, and a Relationship change says **Because of** the Deal (by its title) or Contract (`Sales Contract from 15 Jan 2026`) that caused it, linking to it: the link opens the Company's Deals or Contracts tab with that one marked. One archived since isn't on those tabs, so it is named without a link, followed by "(archived since)"; a History page's `causes` say which are archived.

## API

Every route needs a signed-in User. The Role column is the lowest Role allowed; each route declares it next to its definition in `apps/api/src/contracts/routes.ts`. Entering, editing and ending are open to Members, but a Member may do them only at Companies they own (see [contacts.md](contacts.md#what-owners-may-do)).

| Method | Path                           | Role   | Purpose                                                                                          |
| ------ | ------------------------------ | ------ | ------------------------------------------------------------------------------------------------ |
| POST   | `/api/companies/:id/contracts` | Member | Enter a sales, supplier or partnership Contract (Owners and Admins)                              |
| GET    | `/api/companies/:id/contracts` | Member | A company's Contracts, newest start date first (`limit`, `offset`)                               |
| GET    | `/api/contracts/:id`           | Member | One Contract, with its totals and whether it is running                                          |
| PATCH  | `/api/contracts/:id`           | Member | Edit its start date, lines, prices of Supplies, Discount or texts (Owners and Admins, `version`) |
| POST   | `/api/contracts/:id/end`       | Member | End a partnership Contract by hand (Owners and Admins, `version`)                                |
| GET    | `/api/contracts/:id/history`   | Member | A Contract's History, newest first (`limit`, `offset`)                                           |
| POST   | `/api/contracts/:id/archive`   | Member | Archive a Contract on its own (Owners and Admins, `version`, `note`)                             |
| POST   | `/api/contracts/:id/restore`   | Member | Restore an archived Contract (Owners and Admins, `version`, `note`)                              |
| GET    | `/api/archived/contracts`      | Member | The Archived view's Contracts of the companies one may see                                       |

Errors are RFC 9457 problem responses; validation errors list the offending fields. A stale `version` answers `409` with the `stale-version` problem, and a change to an ended Contract `409` with `contract-ended`.
