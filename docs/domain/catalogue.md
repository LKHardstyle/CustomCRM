# Catalogue

The **Catalogue** is what Deals and Contracts draw on: the **Products** the Team sells, the **Stages** of the pipeline, the **one-time period**, and the **Supplies** the Team buys. **Admins** keep it from the **Admin settings** page, except that Owners add Supplies too; every User reads it. See `GLOSSARY.md` for the terms, and #81 for how Deals and Contracts use it.

## Money

The whole CRM uses one currency, set in the API's configuration (`CURRENCY`, an ISO 4217 code, `EUR` unless set). Prices are integers in its minor unit (cents for EUR), never floats. The Products list carries the currency so that clients show prices in it. Changing `CURRENCY` later converts no price.

## Products

- A Product has a **name** (trimmed, 1–200 characters), a **price** (an integer from 0 to 2,147,483,647 in the minor unit) and is **active** or **retired**.
- Admins add Products (`POST /api/products`), and rename, reprice and retire them (`PATCH /api/products/:id`) with the `version` they loaded (`409` if stale). An edit that changes nothing writes nothing.
- A name is unique among active Products, compared case-insensitively: a clash is `409` (`duplicate`, at `/name`), as for Company names. A retired Product frees its name, so a Product sold again can be added anew under the same name.
- Retiring can't be undone (`retired: false` is `400`). A retired Product can't be added to a Deal or Contract, and those that have it keep it.
- Changing a price changes no Deal or Contract: each line keeps the price the Product had when it was added.
- Products are never deleted, because past Deals and Contracts refer to them.
- The list (`GET /api/products`) shows the active Products by name, and with `includeRetired=true` the retired ones too. It is the whole list, not in pages.

## Stages

- The Stages are the open steps of the pipeline, in an order Admins keep. **Won** and **Lost** are how a Deal ends, not Stages, and never appear in the list.
- The list (`GET /api/stages`) is in order, each Stage with its `position`, counted from 1 with no gaps. The migration starts it as Qualified, Proposal and Negotiation.
- Admins add a Stage at the end of the list (`POST /api/stages`), and rename it or move it to a position (`PATCH /api/stages/:id`, with `version`, `409` if stale). Moving one shifts those in between by one; a position past the end of the list is `400`.
- A Stage's name (trimmed, 1–100 characters) is unique among Stages, compared case-insensitively (`409`, `duplicate`, at `/name`).
- Admins remove a Stage (`DELETE /api/stages/:id`); the Stages after it move up by one. There is always at least one Stage: removing the last is `409` (`cannot-remove-stage`). So is removing one that an open Deal stands in: whatever stands in a Stage refers to it with `on delete restrict`.
- Changes to the Stages run one after another, so two Admins at once can't leave gaps or remove the last Stage between them.

## The one-time period

- How long a one-time Contract counts as running after it starts, in whole months: 12 unless an Admin sets it.
- Any User reads it (`GET /api/settings/one-time-period`); Admins set it (`PUT`, 1–120 months, `400` otherwise).
- A one-time Contract takes the period at the moment it is created; changing the period later moves no existing Contract.

## Supplies

- A **Supply** is something the Team buys (see `GLOSSARY.md`). It has a primary **name**, any number of **other names**, and a **unit** (trimmed, 1–50 characters, such as `piece`, `kg` or `licence`) so that quantities compare across Suppliers. It has no price: each supplier Contract line carries the price agreed with that Supplier (see [contracts.md](contracts.md)).
- Names are trimmed, 1–200 characters, and unique across every name of every Supply, compared case-insensitively. A name another Supply has, or this one already has, is `409` (`duplicate`, at `/name` or `/addNames/<n>`), as for Product names, and the message names the Supply that has it: `A4 paper is already a name of Printer paper.` A name sent twice in one request is `400`.
- **Owners** of any Company and **Admins** add a Supply (`POST /api/supplies`, `name` and `unit`) and add other names to one (`PATCH /api/supplies/:id`, `addNames` with the `version` they loaded, `409` if stale). Either every name is added or none is. Any other Member gets `403` (`role-required`).
- The list (`GET /api/supplies`) is by primary name, in pages (`limit` up to 100, `offset`); `search` keeps the Supplies any of whose names it matches, the way Search matches a Supply (see [search.md](search.md#matching)): every query word starts a word of one of its names, ignoring case and accents, or, from 4 letters, is close to one with a typo. So "A4" finds Printer paper once A4 paper is one of its names, "Tonner" finds Toner, and "ape" finds neither. The Supply picker on a Contract line searches the same way. The list keeps its order by primary name, its `total` and its paging. Each Supply lists its `otherNames` alphabetically.
- **Admins** tidy the list (`PATCH /api/supplies/:id`, with `version`): they rename a Supply (`name`), remove its other names (`removeNames`) and change its unit (`unit`). A Member gets `403` (`role-required`) for any of these, even one who owns a Company. Names are removed first, then the Supply is renamed, then names are added, so one edit can make one of its other names its primary name. A name to remove that isn't one of its other names is `400` at `/removeNames/<n>`. An edit that changes nothing writes nothing.
- Admins **merge** one Supply into another (`POST /api/supplies/:id/merge`, `supplyId` the one that goes, with the `version` of the one that stays). Every Contract line and every name of the one that goes moves to the one that stays, which keeps its own name and unit, so searching by any of the merged Supply's names finds the one that stays. The merged Supply is gone: reading, editing or putting it on a Contract answers as for a Supply that doesn't exist.
  - Both must have the same unit, compared in any case: merging a Supply counted in `box` into one counted in `ream` would change what every quantity means. Another unit is `400` at `/supplyId`; an Admin changes one unit first. So is merging a Supply into itself.
  - A Contract that lists both Supplies would list one Supply twice, so the merge is `409` (`supplies-on-one-contract`, naming the Contract's Company) until one of its lines is removed.
  - The merge is recorded in the History of the Supply that stays (`merged`, with the names it gained as `otherNames`) and of every Contract whose lines moved: each line is a `supplies` change from `A4 paper × 10 at 450` to `Printer paper × 10 at 450`. Those Contracts' `version` goes up.
- A Supply has a **History** (`GET /api/supplies/:id/history`): adding it, adding and removing names (each an `otherNames` change), renaming it, changing its unit, and merging another into it. It starts when Supplies first had one: Supplies added before then show only what changed since.
- **What the Team buys of a Supply** (`GET /api/supplies/:id/lines`) lists every supplier Contract line for it, on Contracts that are not archived at active Companies, across Suppliers: the Supplier, the quantity, the price agreed with that Supplier, the amount, and the Contract with whether it is running on the server's today. Running ones come first, then the cheapest. It is in pages (`limit` up to 100, `offset`) and carries the Supply and the currency.
- Supplies are never deleted, because Contract lines and History refer to them.

## Web app

The navigation shows **Admin settings** to Admins only. The page has a section each for Products (with **Show retired**), Stages (with **Move up**, **Move down** and **Remove**), the one-time period, and Supplies (found by any name, each with **Edit** for its name and unit, **Remove** on each other name, and **Merge into this** to pick another Supply to merge into it). A Member who opens it is told that only Admins can change these settings, and the page asks the API nothing.

Every User opens a **Supply** page (`/supplies/<id>`) from a Supply's name on a supplier Contract, in the Admin settings or in Search. It shows the Supply's names and unit, what the Team buys of it from each Supplier with the price and whether the Contract is running, and the Supply's History.

Search ([search.md](search.md)) finds Products and Supplies too. A Member opens a Product from there on a read-only **Product** page (`/products/<id>`): its name, price and whether it is retired. An Admin opens the Admin settings at `/admin?product=<id>`: **Show retired** is ticked, and the Product is scrolled into view and highlighted.

## API

Every route needs a signed-in User. The Role column is the lowest Role allowed; each route declares it next to its definition in `apps/api/src/catalogue/routes.ts`. A Member gets `403` (`role-required`) from every Admin route, and from adding Supplies or names unless they own a Company.

| Method | Path                            | Role   | Purpose                                                                                                                                      |
| ------ | ------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/products`                 | Member | The currency and the Products by name (`includeRetired`)                                                                                     |
| POST   | `/api/products`                 | Admin  | Add a Product (`name`, `price`)                                                                                                              |
| PATCH  | `/api/products/:id`             | Admin  | Rename, reprice or retire a Product (`version`)                                                                                              |
| GET    | `/api/stages`                   | Member | The Stages in order                                                                                                                          |
| POST   | `/api/stages`                   | Admin  | Add a Stage at the end                                                                                                                       |
| PATCH  | `/api/stages/:id`               | Admin  | Rename a Stage or move it to a `position` (`version`)                                                                                        |
| DELETE | `/api/stages/:id`               | Admin  | Remove a Stage that is not the last and that no open Deal has                                                                                |
| GET    | `/api/settings/one-time-period` | Member | The one-time period in months                                                                                                                |
| PUT    | `/api/settings/one-time-period` | Admin  | Set the one-time period (1–120 months)                                                                                                       |
| GET    | `/api/supplies`                 | Member | Supplies by primary name (`search` any name, `limit`, `offset`)                                                                              |
| POST   | `/api/supplies`                 | Member | Add a Supply (Owners of any Company and Admins)                                                                                              |
| PATCH  | `/api/supplies/:id`             | Member | Add other names (`addNames`, `version`; Owners and Admins); rename (`name`), remove names (`removeNames`), change the unit (`unit`) (Admins) |
| POST   | `/api/supplies/:id/merge`       | Admin  | Merge another Supply (`supplyId`) into this one (`version`)                                                                                  |
| GET    | `/api/supplies/:id/lines`       | Member | Its lines across Suppliers, running first (`limit`, `offset`)                                                                                |
| GET    | `/api/supplies/:id/history`     | Member | Its History, newest first (`limit`, `offset`)                                                                                                |

Errors are RFC 9457 problem responses; validation errors list the offending fields. A duplicate name answers `409` with the `duplicate` problem, merging two Supplies a Contract both lists answers `409` with the `supplies-on-one-contract` problem, and removing the last Stage or one in use answers `409` with the `cannot-remove-stage` problem.
